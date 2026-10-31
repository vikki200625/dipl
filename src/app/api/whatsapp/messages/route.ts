import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { WhatsAppMessage } from "@/server/models/whatsapp-message";
import { isWhatsAppConfigured, normalizePhone, sendTemplate, sendText } from "@/server/services/whatsapp";
import { withAuth, successResponse, errorResponse } from "@/lib/api-utils";

export async function GET(req: NextRequest) {
  return withAuth(async () => {
    await connectDB();
    const phone = normalizePhone(req.nextUrl.searchParams.get("phone") ?? "");
    if (phone.length < 11) return errorResponse("A valid phone number is required", "INVALID_PHONE", 400);

    const messages = await WhatsAppMessage.find({ phone }).sort({ createdAt: -1 }).limit(300).lean();
    return successResponse(messages.reverse());
  }, "settings.view");
}

export async function POST(req: NextRequest) {
  return withAuth(async (user) => {
    const body = await req.json().catch(() => ({}));
    const phone = normalizePhone(String(body.phone ?? ""));
    if (phone.length < 11) return errorResponse("A valid phone number is required", "INVALID_PHONE", 400);
    if (!isWhatsAppConfigured()) return errorResponse("WhatsApp is not configured yet", "NOT_CONFIGURED", 400);

    if (body.mode === "template") {
      const templateName = String(body.templateName ?? "").trim();
      const languageCode = String(body.languageCode ?? "en").trim() || "en";
      const params = Array.isArray(body.params) ? body.params.map((p: unknown) => String(p)) : [];
      if (!templateName) return errorResponse("Template name is required", "MISSING_TEMPLATE", 400);

      const result = await sendTemplate(phone, templateName, languageCode, params, user.name ?? undefined);
      if (!result.ok) return errorResponse(result.error ?? "Could not send template", "SEND_FAILED", 502);
      return successResponse({ id: result.id });
    }

    const text = String(body.text ?? "").trim();
    if (!text) return errorResponse("Message text is required", "MISSING_TEXT", 400);

    const result = await sendText(phone, text, user.name ?? undefined);
    if (!result.ok) return errorResponse(result.error ?? "Could not send message", "SEND_FAILED", 502);
    return successResponse({ id: result.id });
  }, "settings.view");
}
