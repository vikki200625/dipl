import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog, type IPriceBand } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

/**
 * Confirms a dispatch has arrived at site. Stock already left inventory at
 * dispatch time — this is the step that makes it count toward the project's
 * Allocated total.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  // Confirming arrival at site is done either by the warehouse/inventory team
  // (inventory.receive) or by the project in-charge who raised the requirement
  // (purchase_request.create).
  if (!user.permissions.includes("inventory.receive") && !user.permissions.includes("purchase_request.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const existing = await ProjectSiteLog.findOne({ _id: id, type: "dispatch" });
  if (!existing) return errorResponse("Dispatch not found", "NOT_FOUND", 404);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === String(existing.project)))
    return errorResponse("Dispatch not found", "NOT_FOUND", 404);
  if (existing.deliveryStatus === "delivered")
    return errorResponse("This dispatch was already marked delivered", "ALREADY_DELIVERED", 409);
  // A requested requirement must be physically sent (see /send) before it can be
  // confirmed as delivered — jumping straight from "requested" skips that check.
  if (existing.deliveryStatus !== "in_transit")
    return errorResponse("This dispatch must be sent before it can be marked delivered", "NOT_IN_TRANSIT", 409);

  const deliveredAt = new Date();
  // Freeze the arrival day onto each price band so the day/price pair is kept
  // permanently, even if the requirement was raised days earlier.
  const priceBands = (existing.priceBands ?? []).map((b: IPriceBand) => ({ ...b, date: deliveredAt }));

  const entry = await ProjectSiteLog.findOneAndUpdate(
    { _id: id, type: "dispatch", deliveryStatus: "in_transit" },
    {
      $set: {
        deliveryStatus: "delivered",
        deliveredAt,
        priceBands,
        ...(mongoose.isValidObjectId(user.id) ? { deliveredBy: new mongoose.Types.ObjectId(user.id) } : {}),
      },
    },
    { new: true }
  );
  if (!entry)
    return errorResponse("This dispatch was already sent on or delivered", "ALREADY_DELIVERED", 409);

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "project_site_logs",
    recordId: entry._id.toString(),
    newValue: { deliveryStatus: "delivered" },
  });

  const populated = await ProjectSiteLog.findById(id)
    .populate("project", "projectId name")
    .populate("material", "name category make size unit")
    .lean();

  return successResponse(populated);
}
