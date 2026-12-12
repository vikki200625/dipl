import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse } from "@/lib/api-utils";
import { getCeoReportData } from "@/server/services/ceo-report";
import { buildCeoReportPdf } from "@/server/services/ceo-report-pdf";

export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("dashboard.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const data = await getCeoReportData();
  const pdf = await buildCeoReportPdf(data);
  const stamp = new Date(data.generatedAt).toISOString().slice(0, 10);

  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="CEO-Report-${stamp}.pdf"`,
      "Content-Length": String(pdf.length),
    },
  });
}
