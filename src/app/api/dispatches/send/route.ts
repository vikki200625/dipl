import { NextRequest, after } from "next/server";
import mongoose from "mongoose";
import { notifyInTransit } from "@/server/services/whatsapp";
import { markDispatchInTransit } from "@/server/services/dispatch-send";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/**
 * Dispatches several requested lines at once. They go out as one batch so each
 * Project Manager gets a single WhatsApp message with the whole table, not one per line.
 */
export async function PATCH(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({}));
  const ids: string[] = Array.isArray(body.ids) ? body.ids.filter((i: unknown) => typeof i === "string" && mongoose.isValidObjectId(i)) : [];
  if (ids.length === 0) return errorResponse("Choose at least one dispatch", "VALIDATION_ERROR", 400);

  // Project Managers may only send dispatches that belong to their assigned projects.
  let allowedIds = ids;
  if (user.role === "PROJECT_MANAGER") {
    const assigned = (user.assignedProjects || []).map(String);
    const entries = await ProjectSiteLog.find({ _id: { $in: ids } }).select("project").lean<{ _id: mongoose.Types.ObjectId; project: unknown }[]>();
    const allowedSet = new Set(entries.filter((e) => assigned.includes(String(e.project))).map((e) => String(e._id)));
    allowedIds = ids.filter((id) => allowedSet.has(id));
  }

  const sent: string[] = [];
  const failed: { id: string; message: string }[] = [];
  for (const id of ids) {
    if (!allowedIds.includes(id)) {
      failed.push({ id, message: "Not found" });
      continue;
    }
    const result = await markDispatchInTransit(id, user.id);
    if (result.ok) sent.push(id);
    else failed.push({ id, message: result.message });
  }

  if (sent.length > 0) after(() => notifyInTransit(sent));

  return successResponse({ sent: sent.length, failed });
}
