import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

/**
 * Sets the per-unit rate on a dispatch line raised without a price yet
 * (e.g. a free-issue material whose price is decided later). Replaces the
 * line's price bands with a single band at the new rate — any earlier
 * purchase-price breakdown is provisional until this is set.
 *
 * Allowed even once the line is "delivered": price is often decided after
 * the material has already reached site, and every project figure (cost
 * reports, economics, GRN value) is read live off this same record, so the
 * change takes effect everywhere at once. The audit log keeps the old value
 * so a post-delivery change is always traceable.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const existing = await ProjectSiteLog.findOne({ _id: id, type: "dispatch" });
  if (!existing) return errorResponse("Dispatch not found", "NOT_FOUND", 404);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === String(existing.project)))
    return errorResponse("Dispatch not found", "NOT_FOUND", 404);

  const body = await req.json().catch(() => ({}));
  const rate = Number(body.rate);
  if (!Number.isFinite(rate) || rate < 0) return errorResponse("Enter a valid rate", "VALIDATION_ERROR", 400);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (existing.deliveryStatus === "delivered" && Math.abs(rate - existing.rate) > 1e-6 && !reason)
    return errorResponse("Add a reason for the rate change", "VALIDATION_ERROR", 400);

  const value = Math.round(existing.quantity * rate * 100) / 100;
  const entry = await ProjectSiteLog.findOneAndUpdate(
    { _id: id, type: "dispatch" },
    {
      $set: {
        rate,
        value,
        priceBands: [{ rate, quantity: existing.quantity, value }],
      },
    },
    { new: true }
  )
    .populate("project", "projectId name")
    .populate("material", "name category make size unit")
    .lean();
  if (!entry) return errorResponse("Dispatch not found", "NOT_FOUND", 404);

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "project_site_logs",
    recordId: id,
    previousValue: { rate: existing.rate, value: existing.value, deliveryStatus: existing.deliveryStatus },
    newValue: { rate, value, ...(reason ? { reason } : {}) },
  });

  return successResponse(entry);
}
