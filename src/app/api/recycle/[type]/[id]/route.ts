import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { canManageDeletes, restoreDeleted, type DeletedKind } from "@/server/services/recycle";

type Ctx = { params: Promise<{ type: string; id: string }> };

/** Restore a deleted project or purchase order from the recycle bin. */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { type, id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("recycle.restore") || !canManageDeletes(user))
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (type !== "project" && type !== "purchase_order")
    return errorResponse("Unknown item type", "VALIDATION_ERROR", 400);

  const doc = await restoreDeleted(type as DeletedKind, id, user);
  if (!doc) return errorResponse("Item not found or outside the 30-day window", "NOT_FOUND", 404);
  return successResponse(doc);
}
