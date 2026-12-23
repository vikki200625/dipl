import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { RequirementApproval } from "@/server/models/requirement-approval";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { presentFor } from "@/server/services/project-access";

const RECENT_DAYS = 14;

/**
 * Requirements held because they go over the BOQ, oldest first. With ?project= it also returns
 * recent rejections, so whoever asked can see the answer. No prices: Project Managers read this.
 */
export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const filter: Record<string, unknown> = { status: "pending" };
  const project = req.nextUrl.searchParams.get("project");
  if (project) {
    if (!mongoose.isValidObjectId(project)) return errorResponse("Project not found", "NOT_FOUND", 404);
    filter.project = project;
    delete filter.status;
    filter.$or = [
      { status: "pending" },
      { status: "rejected", decidedAt: { $gte: new Date(Date.now() - RECENT_DAYS * 86_400_000) } },
    ];
  }
  if (user.role === "PROJECT_MANAGER") {
    const assigned = (user.assignedProjects || []).map(String);
    if (project && !assigned.includes(project)) return errorResponse("Project not found", "NOT_FOUND", 404);
    if (!project) filter.project = { $in: assigned };
  }

  const rows = await RequirementApproval.find(filter)
    .select("-rate")
    .populate("project", "projectId name isDeleted")
    .populate("createdBy", "name")
    .populate("decidedBy", "name")
    .sort({ createdAt: 1 })
    .limit(200)
    .lean();
  const visible = rows.filter((r) => r.project && !(r.project as unknown as { isDeleted?: boolean }).isDeleted);
  return successResponse(presentFor(user, visible));
}
