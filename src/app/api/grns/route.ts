import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Project } from "@/server/models/project";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { listGrnLots, type GrnLot } from "@/server/services/project-grn-excel";
import { nextGrnNo } from "@/server/services/order-no";

interface DayGroup {
  _id: { project: mongoose.Types.ObjectId; day: string };
  lines: number;
  quantity: number;
}

// GRN activity: deliveries in, transfers out ("returned" logs count negative).
const ACTIVITY = {
  project: { $ne: null },
  quantity: { $gt: 0 },
  $or: [
    { type: "dispatch", deliveryStatus: "delivered" },
    { type: "returned" },
  ],
};

/**
 * GRNs already generated, plus the projects that are ready for one
 * (material delivered — or transferred out — on days no GRN covers yet).
 */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const [groups, grns] = await Promise.all([
    ProjectSiteLog.aggregate<DayGroup>([
      { $match: ACTIVITY },
      {
        $group: {
          _id: { project: "$project", day: { $dateToString: { format: "%Y-%m-%d", date: "$date" } } },
          lines: { $sum: 1 },
          quantity: { $sum: { $cond: [{ $eq: ["$type", "returned"] }, { $multiply: ["$quantity", -1] }, "$quantity"] } },
        },
      },
    ]),
    Grn.find().populate("project", "projectId name").sort({ createdAt: -1 }).limit(300).lean(),
  ]);

  const key = (p: unknown, d: string) => `${String(p)}|${d}`;
  const stats = new Map(groups.map((g) => [key(g._id.project, g._id.day), g]));

  // Lot keys already covered by a GRN: explicit `lots` on new GRNs; whole days
  // on legacy GRNs (every lot on those days counts as used).
  const pidOf = (g: (typeof grns)[number]) => String((g.project as unknown as { _id: unknown })?._id ?? g.project);
  const lotsCache = new Map<string, GrnLot[]>();
  const lotsOf = async (pid: string): Promise<GrnLot[]> => {
    if (!lotsCache.has(pid)) lotsCache.set(pid, await listGrnLots(pid));
    return lotsCache.get(pid) ?? [];
  };
  const usedKeysOf = async (pid: string): Promise<Set<string>> => {
    const used = new Set<string>();
    for (const g of grns.filter((x) => pidOf(x) === pid)) {
      if (g.lots?.length) g.lots.forEach((k: string) => used.add(k));
      else {
        const daySet = new Set(g.days as string[]);
        (await lotsOf(pid)).filter((l) => daySet.has(l.day)).forEach((l) => used.add(l.key));
      }
    }
    return used;
  };

  // Not-yet-GRNed lots per project — the client picks any of them (any dates)
  // into the next GRN.
  const candidatePids = [...new Set(groups.map((g) => String(g._id.project)))];
  const pending: Array<{ projectId: string; lots: GrnLot[]; days: string[]; from: string; to: string; lines: number; quantity: number }> = [];
  for (const pid of candidatePids) {
    const used = await usedKeysOf(pid);
    const lots = (await lotsOf(pid)).filter((l) => !used.has(l.key));
    if (!lots.length) continue;
    const days = [...new Set(lots.map((l) => l.day))].sort();
    pending.push({
      projectId: pid,
      lots,
      days,
      from: days[0],
      to: days[days.length - 1],
      lines: lots.reduce((s, l) => s + l.lines, 0),
      quantity: Math.round(lots.reduce((s, l) => s + l.quantity, 0) * 10000) / 10000,
    });
  }
  const projects = await Project.find({ _id: { $in: pending.map((p) => p.projectId) } })
    .select("projectId name")
    .lean<{ _id: unknown; projectId: string; name: string }[]>();

  return successResponse({
    grns: grns.map((g) => {
      const pid = (g.project as unknown as { _id: unknown })?._id ?? g.project;
      const s = g.days.map((d: string) => stats.get(key(pid, d)));
      return {
        ...g,
        lines: s.reduce((n: number, x: DayGroup | undefined) => n + (x?.lines ?? 0), 0),
        quantity: Math.round(s.reduce((n: number, x: DayGroup | undefined) => n + (x?.quantity ?? 0), 0) * 10000) / 10000,
      };
    }),
    pending: pending
      .map((p) => ({ ...p, project: projects.find((x) => String(x._id) === p.projectId) ?? null }))
      .sort((a, b) => b.to.localeCompare(a.to)),
  });
}

/**
 * Creates the project's next GRN (sequence = max + 1) from the challan lots
 * the client picked — any dates, any order. Omit `lots` to take every
 * not-yet-GRNed lot in one go. A lot already on a GRN cannot be picked again.
 * Legacy day-based GRNs (no `lots`) count as covering every lot on their days.
 */
export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();
  if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);
  const requested: string[] | undefined = Array.isArray(body.lots)
    ? Array.from(new Set<string>(body.lots.map((x: unknown) => String(x))))
    : undefined;
  if (requested && requested.length === 0)
    return errorResponse("Pick at least one challan for this GRN", "VALIDATION_ERROR", 400);

  for (let attempt = 0; attempt < 5; attempt++) {
    const [allLots, earlier] = await Promise.all([
      listGrnLots(body.project),
      Grn.find({ project: body.project }).select("grnNo days lots sequence").lean<{ _id: mongoose.Types.ObjectId; grnNo: string; days: string[]; lots?: string[]; sequence: number }[]>(),
    ]);
    const used = new Set<string>();
    for (const g of earlier) {
      if (g.lots?.length) g.lots.forEach((k) => used.add(k));
      else {
        const daySet = new Set(g.days);
        allLots.filter((l) => daySet.has(l.day)).forEach((l) => used.add(l.key));
      }
    }
    const unused = allLots.filter((l) => !used.has(l.key));
    const unusedKeys = new Set(unused.map((l) => l.key));

    let chosenKeys: string[];
    if (requested) {
      const bad = requested.find((k) => !unusedKeys.has(k));
      if (bad) {
        const lot = allLots.find((l) => l.key === bad);
        return errorResponse(
          lot ? `Challan ${lot.challanNo ?? lot.day} is already on a GRN` : "One of the selected challans is not available for this project",
          "VALIDATION_ERROR",
          400,
        );
      }
      chosenKeys = requested;
    } else {
      chosenKeys = unused.map((l) => l.key);
    }
    if (chosenKeys.length === 0)
      return errorResponse("Everything received by (or transferred out of) this project is already on a GRN", "NOTHING_RECEIVED", 400);

    const days = [...new Set(allLots.filter((l) => chosenKeys.includes(l.key)).map((l) => l.day))].sort();
    const sequence = earlier.reduce((m, g) => Math.max(m, g.sequence), 0) + 1;
    const grnNo = await nextGrnNo();
    try {
      const doc = await Grn.create({ grnNo, project: body.project, sequence, days, lots: chosenKeys, createdBy: user.id });
      await createAuditLog({
        userId: user.id,
        action: "create",
        module: "grns",
        recordId: doc._id.toString(),
        newValue: { grnNo, project: body.project, sequence, lots: chosenKeys, days },
      });
      return successResponse(doc, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!msg.includes("E11000")) return errorResponse("Could not create the GRN", "CREATE_ERROR", 400);
      // Number or sequence taken by a concurrent request — recompute and try again.
    }
  }
  return errorResponse("Could not allocate a GRN number", "CREATE_ERROR", 409);
}

/** Lot keys a GRN covers: stored `lots`, or every lot on its days for legacy GRNs. */
function coveredKeys(g: { days: string[]; lots?: string[] }, allLots: GrnLot[]): string[] {
  if (g.lots?.length) return g.lots;
  const daySet = new Set(g.days);
  return allLots.filter((l) => daySet.has(l.day)).map((l) => l.key);
}

/**
 * Reorganize a project's GRNs in one save: body { project, assignments } where
 * assignments maps lotKey -> grnId | "new" | null (unassigned). Lots not in the
 * map keep their current GRN. GRNs emptied by the move are deleted; lots sent
 * to "new" become one fresh GRN (next sequence). This is the Customize-GRN
 * editor: shrink GRN-1, grow GRN-2/GRN-3, or spin off a new GRN, in one go.
 */
export async function PATCH(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);
  const assignmentsRaw = body.assignments as Record<string, unknown> | undefined;
  if (!assignmentsRaw || typeof assignmentsRaw !== "object" || Array.isArray(assignmentsRaw) || Object.keys(assignmentsRaw).length === 0)
    return errorResponse("No challan assignments given", "VALIDATION_ERROR", 400);

  const projectId = String(body.project);
  const [allLots, grns] = await Promise.all([
    listGrnLots(projectId),
    Grn.find({ project: body.project }).select("grnNo sequence days lots").sort({ sequence: 1 }).lean<{ _id: mongoose.Types.ObjectId; grnNo: string; sequence: number; days: string[]; lots?: string[] }[]>(),
  ]);
  const lotByKey = new Map(allLots.map((l) => [l.key, l]));
  const grnById = new Map(grns.map((g) => [String(g._id), g]));

  // Current assignment per lot, then apply the requested overrides.
  const finalAssign = new Map<string, string | null>();
  for (const g of grns) for (const k of coveredKeys(g, allLots)) finalAssign.set(k, String(g._id));
  for (const [k, v] of Object.entries(assignmentsRaw)) {
    if (!lotByKey.has(k)) return errorResponse("One of the selected challans does not exist for this project", "VALIDATION_ERROR", 400);
    if (v === null) finalAssign.set(k, null);
    else if (v === "new") finalAssign.set(k, "new");
    else if (typeof v === "string" && grnById.has(v)) finalAssign.set(k, v);
    else return errorResponse("One of the selected GRNs does not belong to this project", "VALIDATION_ERROR", 400);
  }

  const daysOf = (keys: string[]) => [...new Set(keys.map((k) => lotByKey.get(k)!.day))].sort();
  const changed: unknown[] = [];
  const deletedIds: string[] = [];
  let createdId: string | null = null;

  for (const g of grns) {
    const keys = allLots.map((l) => l.key).filter((k) => finalAssign.get(k) === String(g._id));
    const before = new Set(coveredKeys(g, allLots));
    const unchanged = keys.length === before.size && keys.every((k) => before.has(k));
    if (keys.length === 0) {
      if (unchanged) continue;
      await Grn.deleteOne({ _id: g._id });
      deletedIds.push(String(g._id));
      await createAuditLog({
        userId: user.id,
        action: "delete",
        module: "grns",
        recordId: String(g._id),
        previousValue: { grnNo: g.grnNo, sequence: g.sequence, lots: [...before], days: g.days },
        newValue: { note: "Emptied by GRN reorganize — removed" },
      });
      continue;
    }
    if (unchanged) continue;
    const days = daysOf(keys);
    const doc = await Grn.findByIdAndUpdate(g._id, { $set: { lots: keys, days } }, { new: true }).lean();
    changed.push(doc);
    await createAuditLog({
      userId: user.id,
      action: "update",
      module: "grns",
      recordId: String(g._id),
      previousValue: { lots: g.lots ?? [...before], days: g.days },
      newValue: { grnNo: g.grnNo, lots: keys, days },
    });
  }

  const newKeys = allLots.map((l) => l.key).filter((k) => finalAssign.get(k) === "new");
  if (newKeys.length) {
    const sequence = grns.reduce((m, g) => Math.max(m, g.sequence), 0) + 1;
    const grnNo = await nextGrnNo();
    const days = daysOf(newKeys);
    const doc = await Grn.create({ grnNo, project: body.project, sequence, days, lots: newKeys, createdBy: user.id });
    createdId = String(doc._id);
    changed.push(doc.toObject());
    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "grns",
      recordId: createdId,
      newValue: { grnNo, project: body.project, sequence, lots: newKeys, days },
    });
  }

  const surviving = await Grn.find({ project: body.project }).select("grnNo sequence days lots").sort({ sequence: 1 }).lean();
  return successResponse({ grns: surviving, changed, deletedIds, createdId });
}
