import mongoose from "mongoose";
import { Challan } from "@/server/models/challan";
import { sourceFilter } from "@/server/services/challan";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import "@/server/models/material";
import "@/server/models/project";
import type { PieceMark } from "@/lib/pieces";

/**
 * Active challans — generated challans whose goods are still on the road:
 * at least one of that project-day's dispatches is "in_transit". Once the site
 * confirms everything arrived, the challan drops off this list.
 */

interface Line extends PieceMark {
  _id: mongoose.Types.ObjectId;
  project: mongoose.Types.ObjectId;
  productId: string;
  quantity: number;
  value: number;
  date: Date;
  deliveryStatus: "in_transit" | "delivered" | "requested";
  source?: "vendor" | "inventory";
  material: { name: string; make?: string; size?: string; unit: string } | null;
}

const dayOf = (d: Date) => new Date(d).toISOString().slice(0, 10);

/**
 * Requirements that have been raised but not dispatched yet (deliveryStatus
 * "requested"), grouped by project + day. They have no challan — stock hasn't
 * left the warehouse — but they're surfaced alongside active challans so the
 * project in-charge can see what is still pending.
 */
async function getPendingRequirements(): Promise<Movement[]> {
  const lines = await ProjectSiteLog.find({ type: "dispatch", deliveryStatus: "requested", project: { $ne: null } })
    .populate("project", "projectId name location")
    .populate("material", "name make size unit countedUnit countedUnitSize")
    .sort({ date: 1 })
    .lean<(Line & { project: { _id: mongoose.Types.ObjectId; projectId: string; name: string; location?: string } | null })[]>();

  const byKey = new Map<string, typeof lines>();
  for (const l of lines) {
    if (!l.project) continue;
    const key = `${String(l.project._id)}|${dayOf(l.date)}|${l.source ?? "inventory"}`;
    byKey.set(key, [...(byKey.get(key) ?? []), l]);
  }

  return [...byKey.values()].map((group) => {
    const p = group[0].project!;
    const day = dayOf(group[0].date);
    const source = group[0].source ?? "inventory";
    return {
      _id: `req-${String(p._id)}-${day}-${source}`,
      challanNo: "",
      pending: true,
      dispatchDate: day,
      source,
      transportMode: "",
      vehicleNumber: undefined,
      createdAt: group.reduce((min, l) => (l.date < min ? l.date : min), group[0].date),
      project: { _id: String(p._id), projectId: p.projectId, name: p.name, location: p.location },
      inTransit: 0,
      requested: group.length,
      value: group.reduce((s, l) => s + (l.value ?? 0), 0),
      lines: group.map((l) => ({
        _id: String(l._id),
        productId: l.productId,
        quantity: l.quantity,
        deliveryStatus: l.deliveryStatus,
        material: l.material,
      })),
    };
  });
}

type Movement = {
  _id: string;
  challanNo: string;
  pending: boolean;
  dispatchDate: string;
  source: "vendor" | "inventory";
  transportMode: string;
  vehicleNumber?: string;
  createdAt: Date;
  project: { _id: string; projectId: string; name: string; location?: string };
  inTransit: number;
  requested: number;
  value: number;
  lines: (PieceMark & {
    _id: string;
    productId: string;
    quantity: number;
    deliveryStatus: "in_transit" | "delivered" | "requested";
    material: { name: string; make?: string; size?: string; unit: string } | null;
  })[];
};

export async function getActiveChallans(): Promise<Movement[]> {
  const pending = await getPendingRequirements();

  // Days with something still in transit, per project and journey.
  const transit = await ProjectSiteLog.aggregate<{ _id: { project: mongoose.Types.ObjectId; day: string; source: "vendor" | "inventory" } }>([
    { $match: { type: "dispatch", deliveryStatus: "in_transit", project: { $ne: null } } },
    { $group: { _id: { project: "$project", day: { $dateToString: { format: "%Y-%m-%d", date: "$date" } }, source: { $ifNull: ["$source", "inventory"] } } } },
  ]);
  if (transit.length === 0) return pending;

  const challans = await Challan.find({
    $or: transit.map((t) => ({ project: t._id.project, dispatchDate: t._id.day, source: sourceFilter(t._id.source) })),
  })
    .populate("project", "projectId name location")
    .sort({ dispatchDate: -1, createdAt: -1 })
    .lean<
      {
        _id: mongoose.Types.ObjectId;
        challanNo: string;
        dispatchDate: string;
        source?: "vendor" | "inventory";
        transportMode: string;
        vehicleNumber?: string;
        createdAt: Date;
        project: { _id: mongoose.Types.ObjectId; projectId: string; name: string; location?: string } | null;
      }[]
    >();
  if (challans.length === 0) return pending;

  // Every sent line on those days — the delivered ones too, so the challan reads in full.
  const days = challans.map((c) => c.dispatchDate).sort();
  const lines = await ProjectSiteLog.find({
    type: "dispatch",
    deliveryStatus: { $in: ["in_transit", "delivered"] },
    project: { $in: [...new Set(challans.map((c) => String(c.project?._id)))] },
    date: { $gte: new Date(`${days[0]}T00:00:00.000Z`), $lt: new Date(new Date(`${days[days.length - 1]}T00:00:00.000Z`).getTime() + 86_400_000) },
  })
    .populate("material", "name make size unit countedUnit countedUnitSize")
    .sort({ date: 1 })
    .lean<Line[]>();

  const byKey = new Map<string, Line[]>();
  for (const l of lines) {
    const key = `${String(l.project)}|${dayOf(l.date)}|${l.source ?? "inventory"}`;
    byKey.set(key, [...(byKey.get(key) ?? []), l]);
  }

  const challanEntries: Movement[] = challans
    .filter((c) => c.project)
    .map((c) => {
      const source = c.source ?? "inventory";
      const own = byKey.get(`${String(c.project!._id)}|${c.dispatchDate}|${source}`) ?? [];
      return {
        _id: String(c._id),
        challanNo: c.challanNo,
        pending: false,
        dispatchDate: c.dispatchDate,
        source,
        transportMode: c.transportMode,
        vehicleNumber: c.vehicleNumber,
        createdAt: c.createdAt,
        project: { ...c.project!, _id: String(c.project!._id) },
        inTransit: own.filter((l) => l.deliveryStatus === "in_transit").length,
        requested: 0,
        value: own.reduce((s, l) => s + (l.value ?? 0), 0),
        lines: own.map((l) => ({
          _id: String(l._id),
          productId: l.productId,
          quantity: l.quantity,
          pieces: l.pieces,
          piecesFor: l.piecesFor,
          sendId: l.sendId,
          deliveryStatus: l.deliveryStatus,
          material: l.material,
        })),
      };
    });

  // Challans (goods on the road) first, then the pending requirements.
  return [...challanEntries, ...pending];
}

export type ActiveChallan = Awaited<ReturnType<typeof getActiveChallans>>[number];
