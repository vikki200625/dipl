import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Challan, TRANSPORT_MODES } from "@/server/models/challan";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Site } from "@/server/models/site";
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

  const challan = await Challan.findById(id)
    .populate({ path: "project", select: "projectId name location customer", populate: { path: "customer", select: "companyName address city state pincode gst phone contactPerson" } })
    .populate("createdBy", "name")
    .lean<Record<string, unknown> & { project: { _id: unknown } | null; dispatchDate: string }>();
  if (!challan || !challan.project) return errorResponse("Challan not found", "NOT_FOUND", 404);

  const start = new Date(`${challan.dispatchDate}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const [lines, site] = await Promise.all([
    ProjectSiteLog.find({
      type: "dispatch",
      project: challan.project._id,
      deliveryStatus: { $in: ["in_transit", "delivered"] },
      date: { $gte: start, $lt: end },
    })
      .populate("material", "name make size unit")
      .sort({ date: 1 })
      .lean(),
    Site.findOne({ project: challan.project._id, isDeleted: { $ne: true } })
      .select("name address city state pincode contactPerson contactNumber")
      .lean(),
  ]);

  return successResponse({ ...challan, lines, site });
}

/** Saves the transport details (vehicle, e-way bill, reason, …) typed in on the challan page. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const body = await req.json();
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : undefined);
  const set: Record<string, unknown> = {};
  if ((TRANSPORT_MODES as readonly string[]).includes(body.transportMode)) set.transportMode = body.transportMode;
  for (const f of ["vehicleNumber", "ewayBillNo", "reason", "placeOfSupply", "timeOfSupply"] as const) {
    const v = text(body[f]);
    if (v !== undefined) set[f] = v;
  }
  if (body.gstPercent !== undefined && body.gstPercent !== "") {
    const g = Number(body.gstPercent);
    if (!(g >= 0 && g <= 28)) return errorResponse("GST must be between 0 and 28", "VALIDATION_ERROR", 400);
    set.gstPercent = g;
  }

  const doc = await Challan.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean();
  if (!doc) return errorResponse("Challan not found", "NOT_FOUND", 404);

  await createAuditLog({ userId: user.id, action: "update", module: "challans", recordId: id, newValue: set });
  return successResponse(doc);
}
