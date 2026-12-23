import { NextRequest } from "next/server";
import { isValidObjectId } from "mongoose";
import { connectDB } from "@/server/db/connection";
import { User } from "@/server/models/user";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { Role } from "@/server/models/role";
import { canManageRole } from "@/server/services/access-control";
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

  const previous = await User.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
  if (!previous) return errorResponse("Not found", "NOT_FOUND", 404);

  const body: Record<string, unknown> = {};
  for (const field of UPDATABLE_FIELDS) {
    if (rawBody[field] !== undefined) body[field] = rawBody[field];
  }

  if (body.password === "") delete body.password;
  // The form sends every field back, so only the ones that really differ count as a change.
  const roleChanged = body.role !== undefined && String(body.role) !== String(previous.role);
  const activeChanged = body.isActive !== undefined && body.isActive !== previous.isActive;
  const idList = (v: unknown) => (Array.isArray(v) ? v.map(String).sort().join() : "");

  if (id === authUser.id) {
    // Here the actor is the person being edited; assigned projects only mean something for a Project Manager.
    const projectsChanged =
      authUser.role === "PROJECT_MANAGER" && body.assignedProjects !== undefined && idList(body.assignedProjects) !== idList(previous.assignedProjects);
    // Also what guarantees an Admin always remains: only an Admin can touch Admins, and never themselves.
    if (roleChanged || activeChanged || projectsChanged)
      return errorResponse("You can't change your own role, projects or active status", "FORBIDDEN", 403);
  } else {
    const currentRole = await Role.findById(previous.role).lean();
    if (currentRole && !canManageRole(authUser, currentRole))
      return errorResponse("This person has access you don't have, so you can't change their account", "FORBIDDEN", 403);
  }
  if (roleChanged) {
    const nextRole = isValidObjectId(body.role) ? await Role.findOne({ _id: body.role, isDeleted: { $ne: true } }).lean() : null;
    if (!nextRole) return errorResponse("Choose a role", "VALIDATION_ERROR", 400);
    if (!canManageRole(authUser, nextRole))
      return errorResponse("You can't give someone a role with more access than your own", "FORBIDDEN", 403);
  }

  if (body.password) {
    if (String(body.password).length < 8) {
      return errorResponse("Password must be at least 8 characters", "WEAK_PASSWORD", 400);
    }
    body.password = await bcrypt.hash(body.password as string, 12);
    // Ends every session signed in before now (checked in lib/auth.ts).
    body.passwordChangedAt = new Date();
  }

  let updated;
  try {
    updated = await User.findByIdAndUpdate(id, { $set: body }, { new: true, runValidators: true })
      .populate("role", "name code")
      .lean();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Update failed";
    if (msg.includes("E11000")) return errorResponse("Email or username already exists", "DUPLICATE", 409);
    return errorResponse(msg, "UPDATE_ERROR", 400);
  }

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
