import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/server/db/connection";
import { getChallanByShareToken } from "@/server/services/challan";
import { renderChallanPdf } from "@/server/services/challan-pdf";

/**
 * Public by design (listed in proxy.ts's publicPrefixes): Meta's servers fetch this
 * directly to attach the challan to a WhatsApp message, with no session of their own.
 * The share token is an unguessable id, not the challan's real database id.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  await connectDB();

  const detail = await getChallanByShareToken(token);
  if (!detail) return new NextResponse("Not found", { status: 404 });
  const challanNo = String((detail as Record<string, unknown>).challanNo ?? "challan");

  const pdf = await renderChallanPdf(detail as never);
  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${challanNo}.pdf"`,
      "Cache-Control": "private, max-age=300",
    },
  });
}
