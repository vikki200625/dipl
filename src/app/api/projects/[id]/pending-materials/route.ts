import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/** Materials this project asked for that have not been fully sent: how much went, how much is pending. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Project not found", "NOT_FOUND", 404);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === id))
    return errorResponse("Project not found", "NOT_FOUND", 404);

  const requested = { $eq: ["$deliveryStatus", "requested"] };
  const rows = await ProjectSiteLog.aggregate([
    { $match: { project: new mongoose.Types.ObjectId(id), type: "dispatch" } },
    {
      $group: {
        _id: "$material",
        pending: { $sum: { $cond: [requested, "$quantity", 0] } },
        held: { $sum: { $cond: [{ $and: [requested, { $eq: ["$reserved", true] }] }, "$quantity", 0] } },
        sent: { $sum: { $cond: [requested, 0, "$quantity"] } },
        expectedDate: { $min: { $cond: [requested, "$expectedDate", null] } },
      },
    },
    { $match: { pending: { $gt: 0 } } },
    { $lookup: { from: "materials", localField: "_id", foreignField: "_id", as: "material" } },
    { $unwind: "$material" },
    {
      $project: {
        _id: 1, pending: 1, held: 1, sent: 1, expectedDate: 1,
        name: "$material.name", productId: "$material.productId", size: "$material.size", unit: "$material.unit",
      },
    },
    { $sort: { name: 1 } },
  ]);
  return successResponse(rows);
}
