import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { presentFor } from "@/server/services/project-access";

/**
 * Dispatches that have left inventory but haven't been confirmed as arrived
 * at site yet — what the "pending deliveries" bell on the SKU master shows,
 * and (filtered to one project via ?project=) what the "Material arrived"
 * button on a project's own page shows.
 */
export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  // Visible to anyone who can see the catalogue, or to the project in-charge who
  // raises requirements and confirms their arrival (purchase_request.create).
  if (!user.permissions.includes("product.view") && !user.permissions.includes("purchase_request.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const project = req.nextUrl.searchParams.get("project");
  const filter: Record<string, unknown> = { type: "dispatch", deliveryStatus: "in_transit" };
  if (project && !mongoose.isValidObjectId(project)) return errorResponse("Not found", "NOT_FOUND", 404);
  if (project) filter.project = project;
  // Project Managers only see what is on its way to the projects assigned to them.
  if (user.role === "PROJECT_MANAGER") {
    const assigned = (user.assignedProjects || []).map(String);
    if (project && !assigned.includes(project)) return errorResponse("Not found", "NOT_FOUND", 404);
    if (!project) filter.project = { $in: assigned };
  }

  const rows = await ProjectSiteLog.find(filter)
    .populate("project", "projectId name")
    .populate("material", "name category make size unit countedUnit countedUnitSize")
    .sort({ date: -1 })
    .lean();

  return successResponse(presentFor(user, { count: rows.length, items: rows }));
}
