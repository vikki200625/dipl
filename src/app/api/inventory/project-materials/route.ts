import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { boqUsage, boqKey, overPart } from "@/server/services/boq-overrun";

interface Group {
  _id: { project: unknown; material: unknown };
  project: { _id: unknown; projectId: string; name: string };
  material: { _id: unknown; productId: string; name: string; unit: string; size?: string; countedUnit?: string; countedUnitSize?: number };
  requested: number;
  held: number;
  inTransit: number;
  delivered: number;
  complimentary: boolean;
  rate: number;
  requests: { id: unknown; quantity: number; reserved: boolean }[];
}

/**
 * Every project with the materials requested for it and how far each has got
 * (requested → in transit → delivered), next to what inventory can still send.
 */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  // Project Managers, if ever given inventory access, still only see their own projects.
  const scope =
    user.role === "PROJECT_MANAGER"
      ? { $in: (user.assignedProjects || []).map((p) => new mongoose.Types.ObjectId(String(p))) }
      : { $ne: null };

  const groups = await ProjectSiteLog.aggregate<Group>([
    { $match: { type: "dispatch", project: scope } },
    {
      $group: {
        _id: { project: "$project", material: "$material" },
        requested: { $sum: { $cond: [{ $eq: ["$deliveryStatus", "requested"] }, "$quantity", 0] } },
        // Stock already set aside for this project's requests — no longer part of free stock.
        held: {
          $sum: {
            $cond: [{ $and: [{ $eq: ["$deliveryStatus", "requested"] }, { $eq: ["$reserved", true] }] }, "$quantity", 0],
          },
        },
        inTransit: { $sum: { $cond: [{ $eq: ["$deliveryStatus", "in_transit"] }, "$quantity", 0] } },
        delivered: { $sum: { $cond: [{ $eq: ["$deliveryStatus", "delivered"] }, "$quantity", 0] } },
        complimentary: { $max: { $cond: ["$complimentary", 1, 0] } },
        rate: { $last: "$rate" },
        requests: {
          $push: {
            $cond: [
              { $eq: ["$deliveryStatus", "requested"] },
              { id: "$_id", quantity: "$quantity", reserved: { $eq: ["$reserved", true] } },
              "$$REMOVE",
            ],
          },
        },
      },
    },
    { $lookup: { from: "projects", localField: "_id.project", foreignField: "_id", as: "project" } },
    { $unwind: "$project" },
    { $match: { "project.isDeleted": { $ne: true } } },
    { $lookup: { from: "materials", localField: "_id.material", foreignField: "_id", as: "material" } },
    { $unwind: "$material" },
    { $addFields: { complimentary: { $eq: ["$complimentary", 1] } } },
  ]);

  const logs = await InventoryLog.find({ material: { $in: groups.map((g) => g.material._id) } })
    .select("material quantityToDispatch")
    .lean<{ material: unknown; quantityToDispatch: number }[]>();
  const available = new Map(logs.map((l) => [String(l.material), l.quantityToDispatch]));
  // Expected (BOQ) vs asked, so the dialog can show the part of a request that goes over the BOQ.
  const usage = await boqUsage([...new Set(groups.map((g) => String(g.project._id)))]);

  const projects = new Map<string, { project: Group["project"]; materials: unknown[]; pending: number }>();
  for (const g of groups) {
    // Nothing left to act on — already fully delivered, so drop it instead of leaving a dead row forever.
    if (g.requested === 0 && g.inTransit === 0) continue;

    const key = String(g.project._id);
    const entry = projects.get(key) ?? { project: g.project, materials: [], pending: 0 };
    entry.pending += g.requested;
    const boq = usage.get(boqKey(key, g.material.productId));
    entry.materials.push({
      materialId: String(g.material._id),
      productId: g.material.productId,
      name: g.material.name,
      size: g.material.size,
      unit: g.material.unit,
      countedUnit: g.material.countedUnit,
      countedUnitSize: g.material.countedUnitSize,
      requested: g.requested,
      held: g.held,
      inTransit: g.inTransit,
      delivered: g.delivered,
      complimentary: g.complimentary,
      rate: g.rate,
      available: available.get(String(g.material._id)) ?? 0,
      planned: boq?.planned ?? null,
      asked: boq?.asked ?? null,
      overBoq: overPart(g.requested, boq),
      requests: g.requests.map((r) => ({ id: String(r.id), quantity: r.quantity, reserved: r.reserved })),
    });
    projects.set(key, entry);
  }

  return successResponse(
    [...projects.values()].sort((a, b) => b.pending - a.pending || a.project.name.localeCompare(b.project.name))
  );
}
