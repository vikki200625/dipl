import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { MaterialShortage } from "@/server/models/material-shortage";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/** Material shortages raised by project requirements, newest first. ?status=open|ordered (default: open). */
export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const status = req.nextUrl.searchParams.get("status") ?? "open";
  const filter: Record<string, unknown> = status === "all" ? {} : { status };
  // Project Managers only see shortages for the projects assigned to them.
  if (user.role === "PROJECT_MANAGER") filter.project = { $in: user.assignedProjects || [] };

  const rows = await MaterialShortage.find(filter)
    .populate("project", "projectId name")
    .populate("material", "size countedUnit countedUnitSize")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  return successResponse(rows);
}
