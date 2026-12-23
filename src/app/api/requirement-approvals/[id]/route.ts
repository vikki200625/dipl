import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { decideApproval } from "@/server/services/requirements";
import { canApproveOverBoq } from "@/config/permissions";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/** Approves or rejects a requirement that goes over the BOQ. Team and Admin only. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!canApproveOverBoq(user.role)) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Request not found", "NOT_FOUND", 404);

  const body = await req.json().catch(() => ({}));
  if (body.action !== "approve" && body.action !== "reject")
    return errorResponse("Choose approve or reject", "VALIDATION_ERROR", 400);
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) || undefined : undefined;

  try {
    const result = await decideApproval(id, body.action === "approve", user.id, note);
    if (!result.ok) return errorResponse(result.message, result.code, result.status);
    return successResponse(result);
  } catch (err) {
    console.error("Could not decide requirement approval", id, err);
    return errorResponse("Could not save the decision", "APPROVAL_ERROR", 500);
  }
}
