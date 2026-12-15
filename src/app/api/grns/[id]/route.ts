import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { getSavedGrnSummary, listGrnLots } from "@/server/services/project-grn-excel";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

type Ctx = { params: Promise<{ id: string }> };
type GrnLean = { _id: mongoose.Types.ObjectId; grnNo: string; project: unknown; sequence: number; days: string[]; lots?: string[] };

/** Lot keys a GRN covers: its stored `lots`, or (legacy day-based GRNs) every lot on its days. */
function grnLotKeys(g: { days: string[]; lots?: string[] }, allLotKeysByDay: Array<{ key: string; day: string }>): string[] {
  if (g.lots?.length) return g.lots;
  const daySet = new Set(g.days);
  return allLotKeysByDay.filter((l) => daySet.has(l.day)).map((l) => l.key);
}

/** One GRN with its challan summary (read live from the delivered dispatches for its lots/days), plus every lot for the project annotated for the Customize picker. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const grn = await Grn.findById(id).populate("createdBy", "name").lean<GrnLean>();
  if (!grn) return errorResponse("GRN not found", "NOT_FOUND", 404);

  const summary = await getSavedGrnSummary(grn);
  if (!summary) return errorResponse("Project not found", "NOT_FOUND", 404);

  const projectId = String((grn.project as { _id?: unknown })?._id ?? grn.project);
  const [siblings, allLotsRaw] = await Promise.all([
    Grn.find({ project: grn.project }).select("grnNo sequence days lots").sort({ sequence: 1 }).lean<{ _id: mongoose.Types.ObjectId; grnNo: string; sequence: number; days: string[]; lots?: string[] }[]>(),
    listGrnLots(projectId),
  ]);
  const usedBy = new Map<string, { id: string; grnNo: string }>();
  for (const s of siblings) for (const k of grnLotKeys(s, allLotsRaw)) usedBy.set(k, { id: String(s._id), grnNo: s.grnNo });
  const thisKeys = new Set(grnLotKeys(grn, allLotsRaw));
  const allLots = allLotsRaw.map((l) => ({
    ...l,
    usedByGrnNo: usedBy.get(l.key)?.grnNo ?? null,
    usedByGrnId: usedBy.get(l.key)?.id ?? null,
    inThisGRN: thisKeys.has(l.key),
  }));
  const projectGrns = siblings.map((s) => ({ _id: String(s._id), grnNo: s.grnNo, sequence: s.sequence }));

  return successResponse({ ...grn, summary, allLots, projectGrns });
}

/**
 * Customize this GRN: replace its challan lots with the picked set (any dates,
 * any order). Lots on other GRNs cannot be taken over — untick them there
 * first. Saving a legacy day-based GRN converts it to lot-based.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const requested: string[] | undefined = Array.isArray(body.lots)
    ? Array.from(new Set<string>(body.lots.map((x: unknown) => String(x))))
    : undefined;
  if (!requested || requested.length === 0)
    return errorResponse("Pick at least one challan for this GRN", "VALIDATION_ERROR", 400);

  const grn = await Grn.findById(id).select("grnNo project days lots").lean<GrnLean>();
  if (!grn) return errorResponse("GRN not found", "NOT_FOUND", 404);

  const projectId = String((grn.project as { _id?: unknown })?._id ?? grn.project);
  const [allLotsRaw, siblings] = await Promise.all([
    listGrnLots(projectId),
    Grn.find({ project: grn.project, _id: { $ne: grn._id } }).select("grnNo days lots").lean<{ grnNo: string; days: string[]; lots?: string[] }[]>(),
  ]);
  const usedByOther = new Map<string, string>();
  for (const s of siblings) for (const k of grnLotKeys(s, allLotsRaw)) usedByOther.set(k, s.grnNo);

  const byKey = new Map(allLotsRaw.map((l) => [l.key, l]));
  for (const k of requested) {
    if (!byKey.has(k)) return errorResponse("One of the selected challans does not exist for this project", "VALIDATION_ERROR", 400);
    const owner = usedByOther.get(k);
    if (owner) return errorResponse(`Challan ${byKey.get(k)?.challanNo ?? k} is already on ${owner} — remove it there first`, "VALIDATION_ERROR", 400);
  }

  const days = [...new Set(requested.map((k) => byKey.get(k)!.day))].sort();
  const doc = await Grn.findByIdAndUpdate(id, { $set: { lots: requested, days } }, { new: true }).lean();
  if (!doc) return errorResponse("GRN not found", "NOT_FOUND", 404);

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "grns",
    recordId: id,
    previousValue: { lots: grn.lots ?? null, days: grn.days },
    newValue: { grnNo: grn.grnNo, lots: requested, days },
  });
  return successResponse(doc);
}
