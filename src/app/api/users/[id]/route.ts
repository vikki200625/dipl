import { NextRequest } from "next/server";
import { isValidObjectId } from "mongoose";
import { connectDB } from "@/server/db/connection";
import { User } from "@/server/models/user";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import bcrypt from "bcryptjs";

/** Fields a caller may update. isDeleted goes through the dedicated recycle-bin endpoints; createdBy is immutable. */
const UPDATABLE_FIELDS = [
  "name",
  "username",
  "email",
  "password",
  "role",
  "phone",
  "department",
  "assignedProjects",
  "isActive",
] as const;

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  await connectDB();
  const authUser = await getAuthenticatedUser();
  if (!authUser) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!authUser.permissions.includes("user.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const { id } = await params;
  if (!isValidObjectId(id)) return errorResponse("Invalid ID", "INVALID_ID", 400);
  const user = await User.findOne({ _id: id, isDeleted: { $ne: true } })
    .populate("role", "name code permissions")
    .lean();
  if (!user) return errorResponse("Not found", "NOT_FOUND", 404);
  return successResponse(user);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  await connectDB();
  const authUser = await getAuthenticatedUser();
  if (!authUser) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!authUser.permissions.includes("user.edit"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const { id } = await params;
  if (!isValidObjectId(id)) return errorResponse("Invalid ID", "INVALID_ID", 400);
  const rawBody = await req.json();

  const body: Record<string, unknown> = {};
  for (const field of UPDATABLE_FIELDS) {
    if (rawBody[field] !== undefined) body[field] = rawBody[field];
  }

  if (body.password) {
    if (String(body.password).length < 8) {
      return errorResponse("Password must be at least 8 characters", "WEAK_PASSWORD", 400);
    }
    body.password = await bcrypt.hash(body.password as string, 12);
  }

  const previous = await User.findById(id).lean();
  if (!previous) return errorResponse("Not found", "NOT_FOUND", 404);

  const updated = await User.findByIdAndUpdate(id, { $set: body }, { new: true })
    .populate("role", "name code")
    .lean();

  await createAuditLog({
    userId: authUser.id,
    action: "update",
    module: "users",
    recordId: id,
    previousValue: { name: (previous as Record<string, unknown>).name, email: (previous as Record<string, unknown>).email },
    newValue: body,
  });

  return successResponse(updated);
}
