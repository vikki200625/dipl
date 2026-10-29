import mongoose from "mongoose";
import { Challan } from "@/server/models/challan";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import "@/server/models/material";
import "@/server/models/project";

/**
 * Active challans — generated challans whose goods are still on the road:
 * at least one of that project-day's dispatches is "in_transit". Once the site
 * confirms everything arrived, the challan drops off this list.
 */

interface Line {
  _id: mongoose.Types.ObjectId;
  project: mongoose.Types.ObjectId;
  productId: string;
  quantity: number;
  value: number;
  date: Date;
  deliveryStatus: "in_transit" | "delivered";
  material: { name: string; make?: string; size?: string; unit: string } | null;
}

const dayOf = (d: Date) => new Date(d).toISOString().slice(0, 10);

export async function getActiveChallans() {
  // Days with something still in transit, per project.
  const transit = await ProjectSiteLog.aggregate<{ _id: { project: mongoose.Types.ObjectId; day: string } }>([
    { $match: { type: "dispatch", deliveryStatus: "in_transit", project: { $ne: null } } },
    { $group: { _id: { project: "$project", day: { $dateToString: { format: "%Y-%m-%d", date: "$date" } } } } },
  ]);
  if (transit.length === 0) return [];

  const challans = await Challan.find({ $or: transit.map((t) => ({ project: t._id.project, dispatchDate: t._id.day })) })
    .populate("project", "projectId name location")
    .sort({ dispatchDate: -1, createdAt: -1 })
    .lean<
      {
        _id: mongoose.Types.ObjectId;
        challanNo: string;
        dispatchDate: string;
        transportMode: string;
        vehicleNumber?: string;
        createdAt: Date;
        project: { _id: mongoose.Types.ObjectId; projectId: string; name: string; location?: string } | null;
      }[]
    >();
  if (challans.length === 0) return [];

  // Every sent line on those days — the delivered ones too, so the challan reads in full.
  const days = challans.map((c) => c.dispatchDate).sort();
  const lines = await ProjectSiteLog.find({
    type: "dispatch",
    deliveryStatus: { $in: ["in_transit", "delivered"] },
    project: { $in: [...new Set(challans.map((c) => String(c.project?._id)))] },
    date: { $gte: new Date(`${days[0]}T00:00:00.000Z`), $lt: new Date(new Date(`${days[days.length - 1]}T00:00:00.000Z`).getTime() + 86_400_000) },
  })
    .populate("material", "name make size unit")
    .sort({ date: 1 })
    .lean<Line[]>();

  const byKey = new Map<string, Line[]>();
  for (const l of lines) {
    const key = `${String(l.project)}|${dayOf(l.date)}`;
    byKey.set(key, [...(byKey.get(key) ?? []), l]);
  }

  return challans
    .filter((c) => c.project)
    .map((c) => {
      const own = byKey.get(`${String(c.project!._id)}|${c.dispatchDate}`) ?? [];
      return {
        _id: String(c._id),
        challanNo: c.challanNo,
        dispatchDate: c.dispatchDate,
        transportMode: c.transportMode,
        vehicleNumber: c.vehicleNumber,
        createdAt: c.createdAt,
        project: { ...c.project!, _id: String(c.project!._id) },
        inTransit: own.filter((l) => l.deliveryStatus === "in_transit").length,
        value: own.reduce((s, l) => s + (l.value ?? 0), 0),
        lines: own.map((l) => ({
          _id: String(l._id),
          productId: l.productId,
          quantity: l.quantity,
          deliveryStatus: l.deliveryStatus,
          material: l.material,
        })),
      };
    });
}

export type ActiveChallan = Awaited<ReturnType<typeof getActiveChallans>>[number];
