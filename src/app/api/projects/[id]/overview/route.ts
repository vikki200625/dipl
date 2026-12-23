import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getProjectOverviewData } from "@/server/services/project-overview";
import { presentBoq, presentEconomics, presentProject } from "@/server/services/project-access";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).includes(id)) {
    return errorResponse("Not found", "NOT_FOUND", 404);
  }

  const data = await getProjectOverviewData(id);
  if (!data) return errorResponse("Not found", "NOT_FOUND", 404);
  return successResponse({
    ...data,
    project: presentProject(user, data.project),
    economics: presentEconomics(user, data.economics),
    boq: presentBoq(user, data.boq),
  });
}
