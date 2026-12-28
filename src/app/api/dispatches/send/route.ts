import { NextRequest, after } from "next/server";
import mongoose from "mongoose";
import { notifyInTransit } from "@/server/services/whatsapp";
import { sendRequestedQuantity, markDispatchInTransit } from "@/server/services/dispatch-send";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import "@/server/models/material";
import { parsePieces, takesPieces, PIECES_ERROR, type PieceMark } from "@/lib/pieces";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/**
 * Dispatches several requested lines at once: { items: [{ id, quantity?, pieces?, together? }] } or { ids }.
 * `pieces` is the hand-typed count for pipe. When one count covers several requests of the same
 * item, those lines share the same `together` text and each carries that count.
 * A quantity below what was requested sends that much and leaves the rest pending. They go out as one batch so each
 * Project Manager gets a single WhatsApp message with the whole table, not one per line.
 */
export async function PATCH(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({}));
  const raw: unknown[] = Array.isArray(body.items) ? body.items : Array.isArray(body.ids) ? body.ids.map((id: unknown) => ({ id })) : [];
  // One entry per line: a repeated id would otherwise send the same request twice over.
  const items = new Map<string, number | undefined>();
  const counts = new Map<string, { pieces: number; together: string }>();
  for (const i of raw as { id?: unknown; quantity?: unknown; pieces?: unknown; together?: unknown }[]) {
    if (typeof i?.id !== "string" || !mongoose.isValidObjectId(i.id)) continue;
    if (i.quantity !== undefined && !(Number(i.quantity) > 0))
      return errorResponse("Enter a quantity above zero for every line", "VALIDATION_ERROR", 400);
    const pieces = parsePieces(i.pieces);
    if (pieces === null) return errorResponse(PIECES_ERROR, "VALIDATION_ERROR", 400);
    if (pieces) counts.set(i.id, { pieces, together: typeof i.together === "string" ? i.together : i.id });
    items.set(i.id, i.quantity === undefined ? undefined : Number(i.quantity));
  }
  const ids = [...items.keys()];
  if (ids.length === 0) return errorResponse("Choose at least one dispatch", "VALIDATION_ERROR", 400);

  // Project Managers may only send dispatches that belong to their assigned projects.
  let allowedIds = ids;
  if (user.role === "PROJECT_MANAGER") {
    const assigned = (user.assignedProjects || []).map(String);
    const entries = await ProjectSiteLog.find({ _id: { $in: ids } }).select("project").lean<{ _id: mongoose.Types.ObjectId; project: unknown }[]>();
    const allowedSet = new Set(entries.filter((e) => assigned.includes(String(e.project))).map((e) => String(e._id)));
    allowedIds = ids.filter((id) => allowedSet.has(id));
  }

  const marks = await pieceMarks(allowedIds, items, counts);

  const sent: string[] = [];
  let lines = 0;
  const failed: { id: string; message: string }[] = [];
  for (const id of ids) {
    if (!allowedIds.includes(id)) {
      failed.push({ id, message: "Not found" });
      continue;
    }
    const quantity = items.get(id);
    const result = quantity === undefined ? await markDispatchInTransit(id, user.id, marks.get(id)) : await sendRequestedQuantity(id, quantity, user.id, marks.get(id));
    if (result.ok) {
      lines++;
      sent.push(...result.entryIds);
    } else failed.push({ id, message: result.message });
  }

  if (sent.length > 0) after(() => notifyInTransit(sent));

  return successResponse({ sent: lines, failed, day: new Date().toISOString().slice(0, 10) });
}

/** The count to stamp on each line: the same for every line of the same item and project sent under one count. */
async function pieceMarks(ids: string[], items: Map<string, number | undefined>, counts: Map<string, { pieces: number; together: string }>) {
  const marks = new Map<string, PieceMark>();
  if (counts.size === 0) return marks;
  const entries = await ProjectSiteLog.find({ _id: { $in: ids.filter((id) => counts.has(id)) } })
    .select("project material quantity")
    .populate("material", "name unit")
    .lean<{ _id: mongoose.Types.ObjectId; project: unknown; quantity: number; material: { _id: unknown; name?: string; unit?: string } | null }[]>();
  const groups = new Map<string, Required<PieceMark>>();
  for (const e of entries) {
    if (!takesPieces(e.material?.unit, e.material?.name)) continue;
    const id = String(e._id);
    const { pieces, together } = counts.get(id)!;
    const key = `${String(e.project)}|${String(e.material!._id)}|${together}|${pieces}`;
    const mark = groups.get(key) ?? { pieces, piecesFor: 0, sendId: new mongoose.Types.ObjectId().toString() };
    mark.piecesFor = Math.round((mark.piecesFor + (items.get(id) ?? e.quantity)) * 10000) / 10000;
    groups.set(key, mark);
    marks.set(id, mark);
  }
  return marks;
}
