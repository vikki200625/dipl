import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";
import { confirmDeliveryFromWhatsApp, DELIVER_PAYLOAD_PREFIX } from "@/server/services/whatsapp";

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
  from: string;
  type: string;
  button?: { payload?: string };
  interactive?: { button_reply?: { id?: string } };
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!validSignature(raw, req.headers.get("x-hub-signature-256"))) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  let body: { entry?: { changes?: { value?: { messages?: WaMessage[] } }[] }[] };
  try {
    body = JSON.parse(raw);
  } catch {
    return new NextResponse("Bad request", { status: 400 });
  }

  const taps: { noticeId: string; from: string }[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const m of change.value?.messages ?? []) {
        const payload = m.type === "button" ? m.button?.payload : m.interactive?.button_reply?.id;
        if (payload?.startsWith(DELIVER_PAYLOAD_PREFIX)) {
          taps.push({ noticeId: payload.slice(DELIVER_PAYLOAD_PREFIX.length), from: m.from });
        }
      }
    }
  }

  // Meta expects a fast 200; do the database work after responding.
  if (taps.length > 0) {
    after(async () => {
      for (const t of taps) await confirmDeliveryFromWhatsApp(t.noticeId, t.from);
    });
  }
  return new NextResponse("ok", { status: 200 });
}
