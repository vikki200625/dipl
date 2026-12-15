import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { getSavedGrnSummary, grnPartsOf, listGrnLots } from "@/server/services/project-grn-excel";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

type Ctx = { params: Promise<{ id: string }> };
type GrnLean = { _id: mongoose.Types.ObjectId; grnNo: string; project: unknown; sequence: number; days: string[]; lots?: string[] };

/** One GRN with its challan summary (read live from the delivered dispatches for its lots/days), plus every lot for the project annotated for the Customize picker. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const grn = await Grn.findById(id).populate("createdBy", "name").lean<GrnLean>();
  if (!grn) return errorResponse("GRN not found", "NOT_FOUND", 404);

  const summary = await getSavedGrnSummary(grn);
  if (!summary) return errorResponse("Project not found", "NOT_FOUND", 404);

  const projectId = String((grn.project as { _id?: unknown })?._id ?? grn.project);
  const allLotsRaw = await listGrnLots(projectId);
  const parts = grnPartsOf(grn, allLotsRaw);
  const partOf = new Map<string, number>();
  parts.forEach((keys, i) => keys.forEach((k) => partOf.set(k, i)));
  const allLots = allLotsRaw.map((l) => ({ ...l, part: partOf.get(l.key) ?? null }));

  return successResponse({ ...grn, summary, allLots, grnParts: parts.map((lots, index) => ({ index, lots })) });
}
