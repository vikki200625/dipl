import { NextRequest, after } from "next/server";
import mongoose from "mongoose";
import { notifyInTransit } from "@/server/services/whatsapp";
import { markDispatchInTransit } from "@/server/services/dispatch-send";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  if (user.role === "PROJECT_MANAGER") {
    const entry = await ProjectSiteLog.findById(id).select("project").lean<{ project: unknown }>();
    if (!entry || !(user.assignedProjects || []).some((p) => String(p) === String(entry.project)))
      return errorResponse("Not found", "NOT_FOUND", 404);
  }

  const result = await markDispatchInTransit(id, user.id);
  if (!result.ok) return errorResponse(result.message, result.code, result.status);

  after(() => notifyInTransit(result.entryIds));

  const populated = await ProjectSiteLog.findById(id)
    .populate("project", "projectId name")
    .populate("material", "name category make size unit")
    .lean();

  return successResponse(populated);
}
