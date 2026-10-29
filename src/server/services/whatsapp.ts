import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import "@/server/models/employee"; // registers the model for populate()
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { DeliveryNotice } from "@/server/models/delivery-notice";

/**
 * WhatsApp Business Cloud API (Meta). Everything here is optional: with no
 * credentials configured the app behaves exactly as before and nothing is sent.
 *
 * Env vars:
 *   WHATSAPP_TOKEN            permanent access token (System User)
 *   WHATSAPP_PHONE_NUMBER_ID  the sending number's id (not the number itself)
 *   WHATSAPP_VERIFY_TOKEN     any string you choose; pasted into Meta's webhook setup
 *   WHATSAPP_APP_SECRET       Meta app secret; used to verify webhook signatures
 *   WHATSAPP_TEMPLATE_NAME    approved template name (default: material_in_transit)
 *   WHATSAPP_TEMPLATE_LANG    template language code (default: en)
 *   WHATSAPP_DEFAULT_COUNTRY_CODE  prefixed to 10-digit numbers (default: 91)
 */
const GRAPH = "https://graph.facebook.com/v21.0";

export const DELIVER_PAYLOAD_PREFIX = "dlv:";

export function isWhatsAppConfigured() {
  return Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

/** Digits only, with country code. "98765 43210" -> "919876543210". */
export function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  const cc = (process.env.WHATSAPP_DEFAULT_COUNTRY_CODE || "91").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10) digits = cc + digits;
  return digits;
}

async function graphSend(body: Record<string, unknown>): Promise<{ ok: boolean; id?: string; error?: string }> {
  try {
    const res = await fetch(`${GRAPH}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: json?.error?.message ?? `HTTP ${res.status}` };
    return { ok: true, id: json?.messages?.[0]?.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

/** Free-form text. Only delivered while the user's 24h service window is open (i.e. right after they tap a button). */
export function sendText(to: string, text: string) {
  return graphSend({ to, type: "text", text: { body: text } });
}

function sendInTransitTemplate(to: string, params: string[], payload: string) {
  return graphSend({
    to,
    type: "template",
    template: {
      name: process.env.WHATSAPP_TEMPLATE_NAME || "material_in_transit",
      language: { code: process.env.WHATSAPP_TEMPLATE_LANG || "en" },
      components: [
        { type: "body", parameters: params.map((text) => ({ type: "text", text })) },
        { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload }] },
      ],
    },
  });
}

// Template variables cannot contain newlines, tabs or runs of spaces.
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function summarise(lines: { name: string; qty: number; unit: string }[]) {
  const text = lines.map((l) => `${l.name} x ${l.qty} ${l.unit}`).join(", ");
  return clean(text.length > 400 ? `${text.slice(0, 397)}...` : text);
}

/**
 * Tells the project's manager and engineer, on WhatsApp, that material is in
 * transit — with a "Material delivered" button. Never throws: a WhatsApp
 * problem must not break a dispatch.
 */
export async function notifyInTransit(logIds: (string | mongoose.Types.ObjectId)[]) {
  try {
    if (!isWhatsAppConfigured() || logIds.length === 0) return;
    await connectDB();

    const logs = await ProjectSiteLog.find({ _id: { $in: logIds }, type: "dispatch", deliveryStatus: "in_transit" })
      .populate("material", "name unit")
      .lean();
    if (logs.length === 0) return;

    // A batch is always for one project, but group defensively.
    const byProject = new Map<string, typeof logs>();
    for (const l of logs) {
      const key = String(l.project);
      byProject.set(key, [...(byProject.get(key) ?? []), l]);
    }

    for (const [projectId, projectLogs] of byProject) {
      const project = await Project.findById(projectId)
        .select("projectId name projectManager projectEngineer")
        .populate("projectManager", "name phone status isDeleted")
        .populate("projectEngineer", "name phone status isDeleted")
        .lean();
      if (!project) continue;

      const people = [project.projectManager, project.projectEngineer] as unknown as (
        | { name: string; phone: string; status?: string; isDeleted?: boolean }
        | null
        | undefined
      )[];
      const seen = new Set<string>();
      const recipients: { name: string; phone: string }[] = [];
      for (const p of people) {
        if (!p?.phone || p.isDeleted || p.status === "inactive") continue;
        const phone = normalizePhone(p.phone);
        if (phone.length < 11 || seen.has(phone)) continue;
        seen.add(phone);
        recipients.push({ name: p.name, phone });
      }
      if (recipients.length === 0) {
        console.warn(`[whatsapp] project ${project.projectId} has no manager/engineer with a phone number; nothing sent`);
        continue;
      }

      const materials = summarise(
        projectLogs.map((l) => {
          const m = l.material as unknown as { name?: string; unit?: string } | null;
          return { name: m?.name ?? l.productId, qty: l.quantity, unit: m?.unit ?? "" };
        })
      );

      for (const r of recipients) {
        const notice = await DeliveryNotice.create({
          project: project._id,
          logs: projectLogs.map((l) => l._id),
          recipientName: r.name,
          recipientPhone: r.phone,
        });
        const result = await sendInTransitTemplate(
          r.phone,
          [clean(project.name), clean(project.projectId), materials],
          `${DELIVER_PAYLOAD_PREFIX}${notice._id}`
        );
        if (result.ok) {
          notice.waMessageId = result.id;
        } else {
          notice.status = "failed";
          notice.error = result.error;
          console.error(`[whatsapp] could not notify ${r.name}: ${result.error}`);
        }
        await notice.save();
      }
    }
  } catch (err) {
    console.error("[whatsapp] notifyInTransit failed", err);
  }
}

/**
 * Handles a tap on the "Material delivered" button. `from` is the sender's
 * WhatsApp number; it must match the person the notice was sent to.
 */
export async function confirmDeliveryFromWhatsApp(noticeId: string, from: string) {
  const to = normalizePhone(from);
  try {
    if (!mongoose.isValidObjectId(noticeId)) return;
    await connectDB();

    const notice = await DeliveryNotice.findById(noticeId);
    if (!notice || normalizePhone(notice.recipientPhone) !== to) return;

    const pending = await ProjectSiteLog.find({
      _id: { $in: notice.logs },
      type: "dispatch",
      deliveryStatus: { $ne: "delivered" },
    });

    if (pending.length === 0) {
      await sendText(to, "This delivery was already marked as delivered. Nothing more to do.");
      return;
    }

    const now = new Date();
    const tag = `Confirmed on WhatsApp by ${notice.recipientName}`;
    for (const p of pending) {
      await ProjectSiteLog.updateOne(
        { _id: p._id },
        { $set: { deliveryStatus: "delivered", deliveredAt: now, note: p.note ? `${p.note} · ${tag}` : tag } }
      );
    }

    notice.status = "confirmed";
    notice.confirmedAt = now;
    await notice.save();

    await sendText(to, `Thank you ${notice.recipientName}. The material has been marked as delivered.`);
  } catch (err) {
    console.error("[whatsapp] confirmDeliveryFromWhatsApp failed", err);
  }
}
