import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getProjectOverviewData } from "@/server/services/project-overview";
import { presentEconomics, presentFor } from "@/server/services/project-access";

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
  const presented = presentFor(user, { ...data, economics: presentEconomics(user, data.economics) });
  // A Project Manager sees no money in general, but the amounts of cost
  // entries he entered himself are his own record — hand those back.
  if (user.role === "PROJECT_MANAGER") {
    const ownAmounts = new Map(
      data.costs.filter((c) => String(c.createdBy ?? "") === user.id).map((c) => [String(c._id), c.amount])
    );
    presented.costs = presented.costs.map((c) =>
      ownAmounts.has(String(c._id)) ? { ...c, amount: ownAmounts.get(String(c._id)) } : c
    );
  }
  return successResponse(presented);
}
