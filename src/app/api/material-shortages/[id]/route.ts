import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { MaterialShortage } from "@/server/models/material-shortage";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/** Marks a shortage as ordered (a purchase order has been raised for it) or back to open. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  if (user.role === "PROJECT_MANAGER") {
    const shortage = await MaterialShortage.findById(id).select("project").lean<{ project: unknown }>();
    if (!shortage || !(user.assignedProjects || []).some((p) => String(p) === String(shortage.project)))
      return errorResponse("Not found", "NOT_FOUND", 404);
  }

  const { status } = await req.json();
  if (status !== "open" && status !== "ordered" && status !== "fulfilled")
    return errorResponse("Invalid status", "VALIDATION_ERROR", 400);

  const row = await MaterialShortage.findByIdAndUpdate(id, { $set: { status } }, { new: true }).lean();
  if (!row) return errorResponse("Shortage not found", "NOT_FOUND", 404);
  return successResponse(row);
}
