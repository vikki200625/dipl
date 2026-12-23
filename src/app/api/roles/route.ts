import { NextRequest } from "next/server";
import { Role } from "@/server/models/role";
import { connectDB } from "@/server/db/connection";
import { handleList } from "@/lib/api-handler";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { RoleCode } from "@/types";
import { permissionChangeError } from "@/server/services/access-control";

export async function GET(req: NextRequest) {
  return handleList(req, {
    model: Role as never,
    permission: "role.view",
    searchFields: ["name", "code"],
  });
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("role.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!name) return errorResponse("Name is required", "VALIDATION_ERROR", 400);
  if (!/^[A-Z][A-Z0-9_]*$/.test(code)) return errorResponse("Code may use only letters, numbers and _", "VALIDATION_ERROR", 400);
  // Several rules go by these codes, so a role made here may never carry one.
  if (code in RoleCode) return errorResponse("This code belongs to a built-in role", "VALIDATION_ERROR", 400);
  const permissions = body.permissions ?? [];
  const refused = permissionChangeError(user, { code, permissions: [] }, permissions);
  if (refused) return errorResponse(refused, "FORBIDDEN", 403);

  const fields = {
    name,
    code,
    description: typeof body.description === "string" ? body.description.trim() : "",
    permissions: [...new Set(permissions as string[])],
  };
  try {
    // isSystem is never taken from the request: only the sync script makes system roles.
    const role = await Role.create({ ...fields, isSystem: false, isDeleted: false });
    await createAuditLog({ userId: user.id, action: "create", module: "roles", recordId: role._id.toString(), newValue: fields });
    return successResponse(role, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Create failed";
    if (msg.includes("E11000")) return errorResponse("A role with this code already exists", "DUPLICATE", 409);
    return errorResponse(msg, "CREATE_ERROR", 400);
  }
}
