import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getSavedGrnSummary } from "@/server/services/project-grn-excel";

type Ctx = { params: Promise<{ id: string }> };

/** One GRN with its challan summary (read live from the delivered dispatches on its days). */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const grn = await Grn.findById(id).populate("createdBy", "name").lean<{ project: unknown; sequence: number; days: string[] }>();
  if (!grn) return errorResponse("GRN not found", "NOT_FOUND", 404);

  const summary = await getSavedGrnSummary(grn);
  if (!summary) return errorResponse("Project not found", "NOT_FOUND", 404);

  return successResponse({ ...grn, summary });
}
