import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { WhatsAppMessage } from "@/server/models/whatsapp-message";
import { isWhatsAppConfigured } from "@/server/services/whatsapp";
import { withAuth, successResponse } from "@/lib/api-utils";

export async function GET(req: NextRequest) {
  return withAuth(async () => {
    await connectDB();
    const search = req.nextUrl.searchParams.get("search")?.trim().toLowerCase() ?? "";

    const rows = await WhatsAppMessage.aggregate([
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: "$phone",
          lastMessageAt: { $first: "$createdAt" },
          lastText: { $first: "$text" },
          lastDirection: { $first: "$direction" },
          lastStatus: { $first: "$status" },
          contactName: { $max: "$contactName" },
          count: { $sum: 1 },
        },
      },
      { $sort: { lastMessageAt: -1 } },
      { $limit: 300 },
    ]);

    const conversations = rows
      .map((r) => ({
        phone: r._id as string,
        contactName: r.contactName as string | undefined,
        lastMessageAt: r.lastMessageAt,
        lastText: r.lastText,
        lastDirection: r.lastDirection,
        lastStatus: r.lastStatus,
        count: r.count,
      }))
      .filter((c) => !search || c.phone.includes(search) || c.contactName?.toLowerCase().startsWith(search));

    return successResponse({ conversations, configured: isWhatsAppConfigured() });
  }, "settings.view");
}
