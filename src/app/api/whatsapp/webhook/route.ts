import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";
import {
  confirmDeliveryFromWhatsApp,
  continueIssueReport,
  DELIVER_PAYLOAD_PREFIX,
  ISSUE_PAYLOAD_PREFIX,
  normalizePhone,
  startIssueReport,
} from "@/server/services/whatsapp";
import { connectDB } from "@/server/db/connection";
import { WhatsAppMessage } from "@/server/models/whatsapp-message";

// Meta calls this URL directly (no session), so it authenticates itself:
// the GET handshake with a verify token, the POST with an HMAC signature.

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (expected && p.get("hub.mode") === "subscribe" && p.get("hub.verify_token") === expected) {
    return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

function validSignature(raw: string, header: string | null) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  const digest = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(digest);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface WaMessage {
  id?: string;
  from: string;
  type: string;
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: { button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } };
  image?: { id?: string };
}

interface WaStatus {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  errors?: { title?: string; message?: string }[];
}

interface WaContact {
  wa_id: string;
  profile?: { name?: string };
}

function previewFor(m: WaMessage): string {
  if (m.type === "text") return m.text?.body ?? "";
  if (m.type === "button") return m.button?.text ?? m.button?.payload ?? "[button]";
  if (m.type === "interactive") return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "[interactive]";
  return `[${m.type}]`;
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!validSignature(raw, req.headers.get("x-hub-signature-256"))) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  let body: {
    entry?: { changes?: { value?: { messages?: WaMessage[]; statuses?: WaStatus[]; contacts?: WaContact[] } }[] }[];
  };
  try {
    body = JSON.parse(raw);
  } catch {
    return new NextResponse("Bad request", { status: 400 });
  }

  const taps: { noticeId: string; from: string }[] = [];
  const issueTaps: { noticeId: string; from: string }[] = [];
  const plainMessages: { from: string; type: string; text?: string; imageId?: string }[] = [];
  const inbound: { phone: string; contactName?: string; waMessageId?: string; type: string; text: string }[] = [];
  const statusUpdates: WaStatus[] = [];

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      const nameByWaId = new Map((value?.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));

      for (const m of value?.messages ?? []) {
        const payload = m.type === "button" ? m.button?.payload : m.interactive?.button_reply?.id;
        if (payload?.startsWith(DELIVER_PAYLOAD_PREFIX)) {
          taps.push({ noticeId: payload.slice(DELIVER_PAYLOAD_PREFIX.length), from: m.from });
        } else if (payload?.startsWith(ISSUE_PAYLOAD_PREFIX)) {
          issueTaps.push({ noticeId: payload.slice(ISSUE_PAYLOAD_PREFIX.length), from: m.from });
        } else if (m.type === "text" || m.type === "image") {
          plainMessages.push({ from: m.from, type: m.type, text: m.text?.body, imageId: m.image?.id });
        }
        inbound.push({
          phone: normalizePhone(m.from),
          contactName: nameByWaId.get(m.from),
          waMessageId: m.id,
          type: m.type,
          text: previewFor(m),
        });
      }

      for (const s of value?.statuses ?? []) statusUpdates.push(s);
    }
  }

  // Meta expects a fast 200; do the database work after responding.
  if (taps.length > 0 || issueTaps.length > 0 || plainMessages.length > 0 || inbound.length > 0 || statusUpdates.length > 0) {
    after(async () => {
      for (const t of taps) await confirmDeliveryFromWhatsApp(t.noticeId, t.from);
      for (const t of issueTaps) await startIssueReport(t.noticeId, t.from);
      for (const m of plainMessages) await continueIssueReport(m.from, { type: m.type, text: m.text, imageId: m.imageId });

      if (inbound.length > 0 || statusUpdates.length > 0) {
        try {
          await connectDB();
          if (inbound.length > 0) {
            await WhatsAppMessage.insertMany(
              inbound.map((m) => ({
                direction: "in",
                phone: m.phone,
                contactName: m.contactName,
                waMessageId: m.waMessageId,
                type: m.type,
                text: m.text,
                status: "received",
              }))
            );
          }
          for (const s of statusUpdates) {
            await WhatsAppMessage.updateOne(
              { waMessageId: s.id },
              { $set: { status: s.status, error: s.errors?.[0]?.message } }
            );
          }
        } catch (err) {
          console.error("[whatsapp] failed to log webhook event", err);
        }
      }
    });
  }
  return new NextResponse("ok", { status: 200 });
}
