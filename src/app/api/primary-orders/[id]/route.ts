import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { PrimaryOrder } from "@/server/models/primary-order";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { canManageDeletes, softDelete } from "@/server/services/recycle";
import { Site } from "@/server/models/site";

/** One purchase order with everything the printable PO document needs. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const order = await PrimaryOrder.findOne({ _id: id, isDeleted: { $ne: true } })
    .populate("vendor", "vendorName contactPerson phone email address city state pincode gst paymentTerms")
    .populate("project", "projectId name location")
    .populate("createdBy", "name")
    .lean<Record<string, unknown> & { project?: { _id: unknown } | null }>();
  if (!order) return errorResponse("Order not found", "NOT_FOUND", 404);

  const site = order.project
    ? await Site.findOne({ project: order.project._id, isDeleted: { $ne: true } })
        .select("name address city state pincode contactPerson contactNumber")
        .lean()
    : null;

  return successResponse({ ...order, site });
}

/** Move a purchase order to the 30-day recycle bin. Team and Admin only. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.delete") || !canManageDeletes(user))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({}));
  const approvedBy = typeof body.approvedBy === "string" ? body.approvedBy.trim() : "";
  if (!approvedBy) return errorResponse("Enter who is giving permission", "VALIDATION_ERROR", 400);

  const doc = await softDelete("purchase_order", id, user, approvedBy.slice(0, 200));
  if (!doc) return errorResponse("Purchase order not found", "NOT_FOUND", 404);
  return successResponse(doc);
}
