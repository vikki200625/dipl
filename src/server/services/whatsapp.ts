import mongoose from "mongoose";
import { recordMaterialChange } from "@/server/services/project-changes";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import "@/server/models/employee"; // registers the model for populate()
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { DeliveryNotice } from "@/server/models/delivery-notice";
import { DeliveryIssue } from "@/server/models/delivery-issue";
import { WhatsAppMessage } from "@/server/models/whatsapp-message";
import { User } from "@/server/models/user";
import { mergeSends, withPieces } from "@/lib/pieces";
import { openChallanForDay, getChallanShareToken } from "@/server/services/challan";

/**
 * WhatsApp Business Cloud API (Meta). Everything here is optional: with no
 * token configured the app behaves exactly as before and nothing is sent.
 *
 * Secrets, always from env vars:
 *   WHATSAPP_TOKEN            permanent access token (System User); setting it turns sending on
 *   WHATSAPP_VERIFY_TOKEN     any string you choose; pasted into Meta's webhook setup
 *   WHATSAPP_APP_SECRET       Meta app secret; used to verify webhook signatures
 *
 * Optional, each with a working default:
 *   WHATSAPP_PHONE_NUMBER_ID  the sending number's id (default: DIPL's number)
 *   WHATSAPP_TEMPLATE_NAME    approved template name (default: material_in_transit)
 *   WHATSAPP_TEMPLATE_LANG    template language code (default: en)
 *   WHATSAPP_DEFAULT_COUNTRY_CODE  prefixed to 10-digit numbers (default: 91)
 *   WHATSAPP_DISPATCH_TEMPLATE_PREFIX  (default: dispatch_notice_) — when the public address is https,
 *                             dispatches go out as one table message with the challan PDF attached,
 *                             using the approved templates "<prefix>1" … "<prefix>6" (one per row count)
 *   PUBLIC_APP_URL            the https address Meta can reach, used for the challan PDF link
 *                             (default: Vercel's own production address, then NEXTAUTH_URL)
 */
const phoneNumberId = () => process.env.WHATSAPP_PHONE_NUMBER_ID || "1376155128921409";

/** Vercel gives its production address without "https://". */
function publicBase() {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return (process.env.PUBLIC_APP_URL || (vercel && `https://${vercel}`) || process.env.NEXTAUTH_URL || "").replace(/\/$/, "");
}

const GRAPH = "https://graph.facebook.com/v21.0";

export const DELIVER_PAYLOAD_PREFIX = "dlv:";
export const ISSUE_PAYLOAD_PREFIX = "iss:";

export function isWhatsAppConfigured() {
  return Boolean(process.env.WHATSAPP_TOKEN);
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
    const res = await fetch(`${GRAPH}/${phoneNumberId()}/messages`, {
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

// Template variables cannot contain newlines, tabs or runs of spaces.
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function summarise(lines: DispatchLine[]) {
  const text = lines.map((l) => `${l.name} x ${withPieces(`${l.qty} ${l.unit}`, l.pieces)}`).join(", ");
  return clean(text.length > 400 ? `${text.slice(0, 397)}...` : text);
}

/** Most item rows one table message can hold; anything beyond is folded into a "+N more" row. */
const MAX_TABLE_ROWS = 6;

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

interface DispatchLine {
  name: string;
  qty: number;
  unit: string;
  pieces?: number;
}

/**
 * Table rows for the message. A template body cannot hold a variable with line
 * breaks, so every row is its own variable on its own line of the template —
 * which is why there is one approved template per row count.
 * No prices: these messages go to Project Managers.
 */
function tableRows(lines: DispatchLine[]): string[] {
  const rowOf = (l: DispatchLine, i: number) => clean(`${i + 1}. ${l.name} | ${withPieces(`${num(l.qty)} ${l.unit}`, l.pieces)}`).slice(0, 250);
  if (lines.length <= MAX_TABLE_ROWS) return lines.map(rowOf);
  const shown = lines.slice(0, MAX_TABLE_ROWS - 1).map(rowOf);
  return [...shown, `+${lines.length - (MAX_TABLE_ROWS - 1)} more items - see the challan`];
}

/**
 * One message: the challan PDF as the header, the item table in the body, and
 * the "Material delivered" / "Report an issue" buttons. A template (unlike a
 * plain message) can carry the PDF and reach someone who has not written to us.
 */
function sendDispatchTemplate(
  to: string,
  o: {
    prefix: string;
    project: string;
    code: string;
    lines: DispatchLine[];
    challanNo: string;
    challanUrl: string;
    deliverPayload: string;
    issuePayload: string;
  }
) {
  const rows = tableRows(o.lines);
  const templateName = `${o.prefix}${rows.length}`;
  // The approved template still has a slot for the total, and a slot cannot be left empty.
  const bodyParams = [clean(o.project), clean(o.code), ...rows, "-", o.challanNo];
  return sendAndLog(
    to,
    {
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANG || "en" },
        components: [
          { type: "header", parameters: [{ type: "document", document: { link: o.challanUrl, filename: `${o.challanNo}.pdf` } }] },
          { type: "body", parameters: bodyParams.map((text) => ({ type: "text", text })) },
          { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: o.deliverPayload }] },
          { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: o.issuePayload }] },
        ],
      },
    },
    { type: "template", text: `${o.challanNo} · ${o.project} (${o.code})\n${rows.join("\n")}`, templateName }
  );
}

/** Phones to alert for a project: the Project Managers it is allotted to, else the project's own manager/engineer. */
async function recipientsFor(project: {
  _id: unknown;
  projectManager?: unknown;
  projectEngineer?: unknown;
}): Promise<{ name: string; phone: string }[]> {
  const assigned = await User.find({ assignedProjects: project._id, isActive: true, isDeleted: { $ne: true } })
    .select("name phone")
    .lean<{ name: string; phone?: string }[]>();

  const seen = new Set<string>();
  const out: { name: string; phone: string }[] = [];
  const add = (name: string, raw?: string) => {
    if (!raw) return;
    const phone = normalizePhone(raw);
    if (phone.length < 11 || seen.has(phone)) return;
    seen.add(phone);
    out.push({ name, phone });
  };

  for (const u of assigned) add(u.name, u.phone);
  if (out.length > 0) return out;

  const people = [project.projectManager, project.projectEngineer] as (
    | { name: string; phone?: string; status?: string; isDeleted?: boolean }
    | null
    | undefined
  )[];
  for (const p of people) {
    if (!p || p.isDeleted || p.status === "inactive") continue;
    add(p.name, p.phone);
  }
  return out;
}

/**
 * Tells the Project Managers a project is allotted to, on WhatsApp, that material
 * is in transit — with "Material delivered" / "Report an issue" buttons. Never
 * throws: a WhatsApp problem must not break a dispatch.
 */
export async function notifyInTransit(logIds: (string | mongoose.Types.ObjectId)[]) {
  try {
    if (!isWhatsAppConfigured() || logIds.length === 0) return;
    await connectDB();

    const logs = await ProjectSiteLog.find({ _id: { $in: logIds }, type: "dispatch", deliveryStatus: "in_transit" })
      .populate("material", "name unit")
      .lean();
    if (logs.length === 0) return;

    // One message per project per dispatch day and journey — the same bucketing the Dispatched page and challans use.
    const groups = new Map<string, { projectId: string; day: string; source: "vendor" | "inventory"; logs: typeof logs }>();
    for (const l of logs) {
      const day = new Date(l.date).toISOString().slice(0, 10);
      const source = l.source ?? "inventory";
      const key = `${String(l.project)}|${day}|${source}`;
      const g = groups.get(key) ?? { projectId: String(l.project), day, source, logs: [] as typeof logs };
      g.logs.push(l);
      groups.set(key, g);
    }

    const prefix = process.env.WHATSAPP_DISPATCH_TEMPLATE_PREFIX || "dispatch_notice_";
    const base = publicBase();
    const canAttachChallan = base.startsWith("https://");

    for (const { projectId, day, source, logs: projectLogs } of groups.values()) {
      const project = await Project.findById(projectId)
        .select("projectId name projectManager projectEngineer")
        .populate("projectManager", "name phone status isDeleted")
        .populate("projectEngineer", "name phone status isDeleted")
        .lean();
      if (!project) continue;

      const recipients = await recipientsFor(project);
      if (recipients.length === 0) {
        console.warn(`[whatsapp] project ${project.projectId} has no allotted Project Manager with a phone number; nothing sent`);
        continue;
      }

      const lines: DispatchLine[] = mergeSends(projectLogs).map((l) => {
        const m = l.material as unknown as { name?: string; unit?: string } | null;
        return { name: m?.name ?? l.productId, qty: l.quantity, unit: m?.unit ?? "", pieces: l.quantity === l.piecesFor ? l.pieces : undefined };
      });

      let challan: { no: string; url: string } | null = null;
      if (canAttachChallan) {
        try {
          const doc = await openChallanForDay(String(project._id), day, source);
          const token = doc ? await getChallanShareToken(doc._id) : null;
          if (doc && token) challan = { no: doc.challanNo, url: `${base}/api/whatsapp/challan-pdf/${token}` };
        } catch (err) {
          console.error("[whatsapp] could not prepare the challan for WhatsApp", err);
        }
      }

      for (const r of recipients) {
        const notice = await DeliveryNotice.create({
          project: project._id,
          logs: projectLogs.map((l) => l._id),
          recipientName: r.name,
          recipientPhone: r.phone,
        });
        const deliverPayload = `${DELIVER_PAYLOAD_PREFIX}${notice._id}`;
        const issuePayload = `${ISSUE_PAYLOAD_PREFIX}${notice._id}`;

        const result =
          challan
            ? await sendDispatchTemplate(r.phone, {
                prefix,
                project: project.name,
                code: project.projectId,
                lines,
                challanNo: challan.no,
                challanUrl: challan.url,
                deliverPayload,
                issuePayload,
              })
            : await sendInTransitTemplate(r.phone, [clean(project.name), clean(project.projectId), summarise(lines)], deliverPayload, issuePayload);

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
      await recordMaterialChange({ project: p.project, kind: "received", item: p.material, quantity: p.quantity, byName: `${notice.recipientName} (WhatsApp)` });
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
