import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Project } from "@/server/models/project";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { grnPartsOf, listGrnLots, type GrnLot } from "@/server/services/project-grn-excel";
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
    const allLots = await lotsOf(pid);
    for (const g of grns.filter((x) => pidOf(x) === pid)) for (const k of coveredKeys(g, allLots)) used.add(k);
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
 * Create the project's single GRN — or add a new part to it — from the challan
 * lots the client picked (any dates, any order). Omit `lots` to take every
 * not-yet-GRNed lot. Physically there is always ONE GRN per project; picked
 * lots become its next part (1st GRN, 2nd GRN, … inside the same document).
 * Legacy day-based GRNs count as covering every lot on their days; appending
 * a part converts the document to parts-based.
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
      Grn.find({ project: body.project }).select("grnNo days lots parts sequence").sort({ sequence: 1 }).lean<{ _id: mongoose.Types.ObjectId; grnNo: string; days: string[]; lots?: string[]; parts?: Array<{ lots: string[] }>; sequence: number }[]>(),
    ]);
    const used = new Set<string>();
    for (const g of earlier) for (const k of coveredKeys(g, allLots)) used.add(k);
    const unused = allLots.filter((l) => !used.has(l.key));
    const unusedKeys = new Set(unused.map((l) => l.key));

    let chosenKeys: string[];
    if (requested) {
      const bad = requested.find((k) => !unusedKeys.has(k));
      if (bad) {
        const lot = allLots.find((l) => l.key === bad);
        return errorResponse(
          lot ? `Challan ${lot.challanNo ?? lot.day} is already on the GRN` : "One of the selected challans is not available for this project",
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

    const daysOf = (keys: string[]) => [...new Set(allLots.filter((l) => keys.includes(l.key)).map((l) => l.day))].sort();
    const existing = earlier[0];
    if (!existing) {
      const grnNo = await nextGrnNo();
      const days = daysOf(chosenKeys);
      try {
        const doc = await Grn.create({
          grnNo,
          project: body.project,
          sequence: 1,
          days,
          parts: [{ lots: chosenKeys }],
          createdBy: user.id,
        });
        await createAuditLog({
          userId: user.id,
          action: "create",
          module: "grns",
          recordId: doc._id.toString(),
          newValue: { grnNo, project: body.project, sequence: 1, parts: [chosenKeys], days },
        });
        return successResponse(doc, 201);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (!msg.includes("E11000")) return errorResponse("Could not create the GRN", "CREATE_ERROR", 400);
        // Number taken by a concurrent request — recompute and try again.
        continue;
      }
    }

    const newParts = [...grnPartsOf(existing, allLots), chosenKeys];
    const days = daysOf(newParts.flat());
    const updated = await Grn.findByIdAndUpdate(
      existing._id,
      { $set: { parts: newParts.map((lots) => ({ lots })), days }, $unset: { lots: "" } },
      { new: true },
    ).lean();
    if (!updated) continue;
    await createAuditLog({
      userId: user.id,
      action: "update",
      module: "grns",
      recordId: String(existing._id),
      newValue: { grnNo: existing.grnNo, appendedPart: chosenKeys, parts: newParts, days },
    });
    return successResponse(updated, 201);
  }
  return errorResponse("Could not allocate a GRN number", "CREATE_ERROR", 409);
}

/** Lot keys a GRN covers: its parts' lots, else flat `lots`, else every lot on its (legacy) days. */
function coveredKeys(g: { days: string[]; lots?: string[]; parts?: Array<{ lots: string[] }> }, allLots: GrnLot[]): string[] {
  return grnPartsOf(g, allLots).flat();
}

/**
 * Replace the project's single GRN parts arrangement in one save:
 * body { project, parts } where parts is the complete desired arrangement —
 * lot keys grouped per part, in order. Lots not listed become unassigned
 * (back in the pool). Empty parts are dropped. Legacy extra GRN documents
 * for the project (pre-parts era) are merged away (their lots are part of
 * the full-state payload from the editor) and removed.
 */
export async function PATCH(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);
  if (!Array.isArray(body.parts)) return errorResponse("No GRN parts given", "VALIDATION_ERROR", 400);

  const allLots = await listGrnLots(String(body.project));
  const lotByKey = new Map(allLots.map((l) => [l.key, l]));
  const seen = new Set<string>();
  const cleanedParts: string[][] = [];
  for (const part of body.parts as unknown[]) {
    if (!Array.isArray(part)) return errorResponse("Each GRN part must be a list of challan keys", "VALIDATION_ERROR", 400);
    const keys = part.map((x) => String(x)).filter((k) => k !== "");
    for (const k of keys) {
      if (!lotByKey.has(k)) return errorResponse("One of the selected challans does not exist for this project", "VALIDATION_ERROR", 400);
      if (seen.has(k)) return errorResponse("A challan cannot be on the GRN twice", "VALIDATION_ERROR", 400);
      seen.add(k);
    }
    if (keys.length) cleanedParts.push(keys);
  }
  if (!cleanedParts.length) return errorResponse("Pick at least one challan for this GRN", "VALIDATION_ERROR", 400);

  const grns = await Grn.find({ project: body.project }).sort({ sequence: 1 }).lean<{ _id: mongoose.Types.ObjectId; grnNo: string; sequence: number; days: string[]; lots?: string[]; parts?: Array<{ lots: string[] }> }[]>();
  if (!grns.length) return errorResponse("Create the GRN first", "VALIDATION_ERROR", 400);

  const days = [...new Set(cleanedParts.flat().map((k) => lotByKey.get(k)!.day))].sort();
  const target = grns[0];
  const previous = { parts: grnPartsOf(target, allLots), days: target.days };
  const updated = await Grn.findByIdAndUpdate(
    target._id,
    { $set: { parts: cleanedParts.map((lots) => ({ lots })), days }, $unset: { lots: "" } },
    { new: true },
  ).lean();
  if (!updated) return errorResponse("GRN not found", "NOT_FOUND", 404);
  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "grns",
    recordId: String(target._id),
    previousValue: previous,
    newValue: { grnNo: target.grnNo, parts: cleanedParts, days },
  });

  // Merge away any legacy extra GRN documents for this project.
  const deletedIds: string[] = [];
  for (const extra of grns.slice(1)) {
    await Grn.deleteOne({ _id: extra._id });
    deletedIds.push(String(extra._id));
    await createAuditLog({
      userId: user.id,
      action: "delete",
      module: "grns",
      recordId: String(extra._id),
      previousValue: { grnNo: extra.grnNo, sequence: extra.sequence, parts: grnPartsOf(extra, allLots), days: extra.days },
      newValue: { note: "Merged into the project's single GRN as parts" },
    });
  }

  return successResponse({ grn: updated, deletedIds });
}
