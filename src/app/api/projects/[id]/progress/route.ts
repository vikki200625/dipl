import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

/**
 * Set how complete a project is, and nothing else about it. The Project Manager
 * may do this on a project assigned to them without any project-edit permission;
 * anyone else needs project.edit.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (user.role === "PROJECT_MANAGER") {
    if (!(user.assignedProjects || []).some((p) => String(p) === id)) return errorResponse("Not found", "NOT_FOUND", 404);
  } else if (!user.permissions.includes("project.edit")) {
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  }
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const body = await req.json().catch(() => null);
  const progress: unknown = body?.progress;
  if (typeof progress !== "number" || !Number.isFinite(progress) || progress < 0 || progress > 100)
    return errorResponse("Completion must be between 0 and 100", "VALIDATION_ERROR", 400);

  const previous = await Project.findOneAndUpdate({ _id: id, isDeleted: { $ne: true } }, { $set: { progress } })
    .select("progress")
    .lean<{ progress?: number }>();
  if (!previous) return errorResponse("Not found", "NOT_FOUND", 404);

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "projects",
    recordId: id,
    previousValue: { progress: previous.progress ?? 0 },
    newValue: { progress },
  });
  return successResponse({ progress });
}
