import { NextRequest } from "next/server";
import { Project } from "@/server/models/project";
import { handleGet, handleUpdate } from "@/lib/api-handler";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { canManageDeletes, softDelete } from "@/server/services/recycle";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleGet(id, {
    model: Project as never,
    permission: "project.view",
    populate: ["customer", "projectManager", "projectEngineer", "assignedTeam"],
    scopeFn: (user) =>
      user.role === "PROJECT_MANAGER" ? { _id: { $in: user.assignedProjects || [] } } : null,
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleUpdate(id, req, {
    model: Project as never,
    permission: "project.edit",
    module: "projects",
    scopeFn: (user) =>
      user.role === "PROJECT_MANAGER" ? { _id: { $in: user.assignedProjects || [] } } : null,
  });
}

/** Move a project to the 30-day recycle bin. Team and Admin only. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.delete") || !canManageDeletes(user))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({}));
  const approvedBy = typeof body.approvedBy === "string" ? body.approvedBy.trim() : "";
  if (!approvedBy) return errorResponse("Enter who is giving permission", "VALIDATION_ERROR", 400);

  const doc = await softDelete("project", id, user, approvedBy.slice(0, 200));
  if (!doc) return errorResponse("Project not found", "NOT_FOUND", 404);
  return successResponse(doc);
}
