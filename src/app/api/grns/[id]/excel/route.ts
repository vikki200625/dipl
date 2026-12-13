import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { getAuthenticatedUser, errorResponse } from "@/lib/api-utils";
import { buildGrnExcel, getSavedGrnSummary } from "@/server/services/project-grn-excel";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const grn = await Grn.findById(id).lean<{ grnNo: string; project: unknown; sequence: number; days: string[] }>();
  if (!grn) return errorResponse("GRN not found", "NOT_FOUND", 404);
  const summary = await getSavedGrnSummary(grn);
  if (!summary) return errorResponse("Project not found", "NOT_FOUND", 404);

  const filterParam = req.nextUrl.searchParams.get("filter");
  const filter = filterParam === "billable" || filterParam === "non-billable" ? filterParam : undefined;
  const file = await buildGrnExcel(summary, grn, filter);
  return new Response(new Uint8Array(file.buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${file.fileName}"`,
      "Content-Length": String(file.buffer.length),
      "Cache-Control": "no-store",
    },
  });
}
