import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { DeliveryIssue } from "@/server/models/delivery-issue";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

type Ctx = { params: Promise<{ id: string }> };

/** Marks an issue resolved or reopens it. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const body = await req.json().catch(() => ({}));
  if (body.status !== "open" && body.status !== "resolved") return errorResponse("Invalid status", "VALIDATION_ERROR", 400);

  const doc = await DeliveryIssue.findByIdAndUpdate(
    id,
    {
      $set: {
        status: body.status,
        resolvedAt: body.status === "resolved" ? new Date() : undefined,
        resolvedBy: body.status === "resolved" ? user.id : undefined,
      },
    },
    { new: true }
  )
    .select("-photo")
    .lean();
  if (!doc) return errorResponse("Issue not found", "NOT_FOUND", 404);

  return successResponse(doc);
}
