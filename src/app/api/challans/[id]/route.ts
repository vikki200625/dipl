import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Challan, TRANSPORT_MODES } from "@/server/models/challan";
import { getChallanDetail } from "@/server/services/challan";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

type Ctx = { params: Promise<{ id: string }> };

/** One challan with its goods (read live from that day's in-transit / delivered dispatches) and both parties. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const detail = await getChallanDetail(id);
  if (!detail) return errorResponse("Challan not found", "NOT_FOUND", 404);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === String(detail.project?._id)))
    return errorResponse("Challan not found", "NOT_FOUND", 404);

  return successResponse(detail);
}

/** Saves the transport details (vehicle, e-way bill, reason, …) typed in on the challan page. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  if (user.role === "PROJECT_MANAGER") {
    const existing = await Challan.findById(id).select("project").lean<{ project: unknown }>();
    if (!existing || !(user.assignedProjects || []).some((p) => String(p) === String(existing.project)))
      return errorResponse("Challan not found", "NOT_FOUND", 404);
  }

  const body = await req.json();
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : undefined);
  const set: Record<string, unknown> = {};
  if ((TRANSPORT_MODES as readonly string[]).includes(body.transportMode)) set.transportMode = body.transportMode;
  for (const f of ["vehicleNumber", "ewayBillNo", "reason", "placeOfSupply", "timeOfSupply", "consigneeGst", "consigneeStateName", "consigneeStateCode"] as const) {
    const v = text(body[f]);
    if (v !== undefined) set[f] = v;
  }
  if (body.deliveryCost !== undefined && body.deliveryCost !== "") {
    const cost = Number(body.deliveryCost);
    if (!Number.isFinite(cost) || !(cost >= 0)) return errorResponse("Delivery cost must be a finite, non-negative number", "VALIDATION_ERROR", 400);
    set.deliveryCost = cost;
  }
  if (body.gstPercent !== undefined && body.gstPercent !== "") {
    const g = Number(body.gstPercent);
    if (!Number.isFinite(g) || !(g >= 0 && g <= 28)) return errorResponse("GST must be a finite number between 0 and 28", "VALIDATION_ERROR", 400);
    set.gstPercent = g;
  }

  const doc = await Challan.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean();
  if (!doc) return errorResponse("Challan not found", "NOT_FOUND", 404);

  await createAuditLog({ userId: user.id, action: "update", module: "challans", recordId: id, newValue: set });
  return successResponse(doc);
}
