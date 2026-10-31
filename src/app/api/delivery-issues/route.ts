import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { DeliveryIssue } from "@/server/models/delivery-issue";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const status = req.nextUrl.searchParams.get("status");
  const filter: Record<string, unknown> = {};
  if (status === "open" || status === "resolved") filter.status = status;

  const issues = await DeliveryIssue.find(filter)
    .select("-photo")
    .populate("project", "projectId name")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();

  return successResponse(issues);
}
