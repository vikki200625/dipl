import { NextRequest } from "next/server";
import { isValidObjectId } from "mongoose";
import { Role } from "@/server/models/role";
import { connectDB } from "@/server/db/connection";
import { handleGet } from "@/lib/api-handler";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { canManageRole, permissionChangeError } from "@/server/services/access-control";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleGet(id, { model: Role as never, permission: "role.view" });
}

/** Changes a role's name, description or permissions. Its code and system flag are fixed: access rules depend on them. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("role.edit")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!isValidObjectId(id)) return errorResponse("Invalid ID", "INVALID_ID", 400);

  const role = await Role.findOne({ _id: id, isDeleted: { $ne: true } });
  if (!role) return errorResponse("Not found", "NOT_FOUND", 404);
  if (!canManageRole(user, role))
    return errorResponse("This role has access you don't have, so you can't change it", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({}));
  const previousValue = { name: role.name, description: role.description, permissions: [...role.permissions] };
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return errorResponse("Name is required", "VALIDATION_ERROR", 400);
    role.name = name;
  }
  if (body.description !== undefined) role.description = String(body.description ?? "").trim();
  if (body.permissions !== undefined) {
    const refused = permissionChangeError(user, { code: role.code, permissions: [...role.permissions] }, body.permissions);
    if (refused) return errorResponse(refused, "FORBIDDEN", 403);
    role.permissions = [...new Set(body.permissions as string[])];
  }
  await role.save();

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "roles",
    recordId: id,
    previousValue,
    newValue: { name: role.name, description: role.description, permissions: [...role.permissions] },
  });
  return successResponse(role);
}
