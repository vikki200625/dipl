import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import "@/server/models/employee"; // registers the model for populate()
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { DeliveryNotice } from "@/server/models/delivery-notice";
import { DeliveryIssue } from "@/server/models/delivery-issue";
import { WhatsAppMessage } from "@/server/models/whatsapp-message";
import { openChallanForDay, getChallanShareToken } from "@/server/services/challan";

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
export const ISSUE_PAYLOAD_PREFIX = "iss:";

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

/** Sends, then logs the attempt so it shows up in the WhatsApp chat page regardless of outcome. */
async function sendAndLog(
  to: string,
  body: Record<string, unknown>,
  log: { type: string; text: string; templateName?: string; sentByName?: string }
) {
  const result = await graphSend(body);
  try {
    await connectDB();
    await WhatsAppMessage.create({
      direction: "out",
      phone: to,
      type: log.type,
      text: log.text,
      templateName: log.templateName,
      waMessageId: result.id,
      status: result.ok ? "sent" : "failed",
      error: result.ok ? undefined : result.error,
      sentByName: log.sentByName,
    });
  } catch (err) {
    console.error("[whatsapp] failed to log outbound message", err);
  }
  return result;
}

/** Free-form text. Only delivered while the user's 24h service window is open (i.e. right after they message in, or tap a button). */
export function sendText(to: string, text: string, sentByName?: string) {
  return sendAndLog(to, { to, type: "text", text: { body: text } }, { type: "text", text, sentByName });
}

/** Sends any approved template by name — this is how you reach someone outside the 24h text window. */
export function sendTemplate(
  to: string,
  templateName: string,
  languageCode: string,
  bodyParams: string[],
  sentByName?: string
) {
  return sendAndLog(
    to,
    {
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: languageCode },
        ...(bodyParams.length > 0
          ? { components: [{ type: "body", parameters: bodyParams.map((text) => ({ type: "text", text })) }] }
          : {}),
      },
    },
    { type: "template", text: `Template "${templateName}": ${bodyParams.join(" · ")}`, templateName, sentByName }
  );
}

/**
 * The in-transit template, with two quick-reply buttons: "Material delivered" and
 * "Report an issue". Meta must have this exact template (same name, same two
 * quick-reply buttons, in that order) approved before this will actually deliver —
 * see WHATSAPP_TEMPLATE_NAME below.
 */
function sendInTransitTemplate(to: string, params: string[], deliverPayload: string, issuePayload: string) {
  const templateName = process.env.WHATSAPP_TEMPLATE_NAME || "material_in_transit";
  return sendAndLog(
    to,
    {
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANG || "en" },
        components: [
          { type: "body", parameters: params.map((text) => ({ type: "text", text })) },
          { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: deliverPayload }] },
          { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: issuePayload }] },
        ],
      },
    },
    { type: "template", text: `Template "${templateName}": ${params.join(" · ")}`, templateName }
  );
}

/** Sends a PDF (or other document) by public link — e.g. the delivery challan alongside the in-transit notice. */
export function sendDocument(to: string, link: string, filename: string, caption: string, sentByName?: string) {
  return sendAndLog(
    to,
    { to, type: "document", document: { link, filename, caption } },
    { type: "document", text: `${filename}: ${caption}`, sentByName }
  );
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

      // All these logs were dispatched today, so one challan covers the whole batch.
      const today = new Date().toISOString().slice(0, 10);
      let challanLink: string | null = null;
      try {
        const challan = await openChallanForDay(String(project._id), today);
        const base = (process.env.NEXTAUTH_URL || "").replace(/\/$/, "");
        if (challan && base) {
          const token = await getChallanShareToken(challan._id);
          if (token) challanLink = `${base}/api/whatsapp/challan-pdf/${token}`;
        }
      } catch (err) {
        console.error("[whatsapp] could not prepare the challan for WhatsApp", err);
      }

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
          `${DELIVER_PAYLOAD_PREFIX}${notice._id}`,
          `${ISSUE_PAYLOAD_PREFIX}${notice._id}`
        );
        if (result.ok) {
          notice.waMessageId = result.id;
        } else {
          notice.status = "failed";
          notice.error = result.error;
          console.error(`[whatsapp] could not notify ${r.name}: ${result.error}`);
        }
        await notice.save();

        if (challanLink) {
          await sendDocument(r.phone, challanLink, "Delivery Challan.pdf", `Delivery challan for ${project.name}`);
        }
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

/** Handles a tap on "Report an issue" — starts the description → photo conversation for that notice. */
export async function startIssueReport(noticeId: string, from: string) {
  const to = normalizePhone(from);
  try {
    if (!mongoose.isValidObjectId(noticeId)) return;
    await connectDB();

    const notice = await DeliveryNotice.findById(noticeId);
    if (!notice || normalizePhone(notice.recipientPhone) !== to) return;

    notice.issueState = "awaiting_description";
    notice.issueDescription = undefined;
    await notice.save();

    await sendText(to, "Please describe the issue with this delivery.");
  } catch (err) {
    console.error("[whatsapp] startIssueReport failed", err);
  }
}

/**
 * Continues an issue report already in progress for this phone (description, then
 * an optional photo). Returns true if the message was consumed as part of that
 * conversation, so the webhook knows not to treat it as an ordinary inbound chat message.
 */
export async function continueIssueReport(
  from: string,
  message: { type: string; text?: string; imageId?: string }
): Promise<boolean> {
  const to = normalizePhone(from);
  try {
    await connectDB();
    const notice = await DeliveryNotice.findOne({ recipientPhone: to, issueState: { $exists: true } }).sort({ updatedAt: -1 });
    if (!notice || !notice.issueState) return false;

    if (notice.issueState === "awaiting_description") {
      const description = (message.text || "").trim();
      if (!description) {
        await sendText(to, "Please describe the issue in a few words.");
        return true;
      }
      notice.issueDescription = description;
      notice.issueState = "awaiting_photo";
      await notice.save();
      await sendText(to, "Thanks. Please attach a photo of the issue, or reply \"skip\" to finish without one.");
      return true;
    }

    // awaiting_photo
    const skip = message.type === "text" && (message.text || "").trim().toLowerCase() === "skip";
    if (!skip && message.type !== "image") {
      await sendText(to, "Please attach a photo, or reply \"skip\" to finish without one.");
      return true;
    }

    let photo: Buffer | undefined;
    let photoMimeType: string | undefined;
    if (!skip && message.imageId) {
      const media = await downloadWhatsAppMedia(message.imageId);
      if (media) {
        photo = media.buffer;
        photoMimeType = media.mimeType;
      }
    }

    await DeliveryIssue.create({
      project: notice.project,
      notice: notice._id,
      reporterName: notice.recipientName,
      reporterPhone: notice.recipientPhone,
      description: notice.issueDescription || "(no description)",
      photo,
      photoMimeType,
    });

    notice.issueState = undefined;
    notice.issueDescription = undefined;
    await notice.save();

    await sendText(to, "Thanks — we've logged this issue and our team will follow up.");
    return true;
  } catch (err) {
    console.error("[whatsapp] continueIssueReport failed", err);
    return false;
  }
}

/** Downloads a WhatsApp inbound media file (two Graph API calls: resolve the id to a URL, then fetch it). */
async function downloadWhatsAppMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
  try {
    const meta = await fetch(`${GRAPH}/${mediaId}`, {
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
    });
    if (!meta.ok) return null;
    const { url, mime_type } = await meta.json();
    if (!url) return null;

    const file = await fetch(url, { headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } });
    if (!file.ok) return null;
    const buffer = Buffer.from(await file.arrayBuffer());
    return { buffer, mimeType: mime_type || "image/jpeg" };
  } catch (err) {
    console.error("[whatsapp] downloadWhatsAppMedia failed", err);
    return null;
  }
}
