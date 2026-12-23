import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { User } from "@/server/models/user";
import {
  getAuthenticatedUser,
  errorResponse,
  successResponse,
  paginatedResponse,
  parsePaginationParams,
  prefixRegex,
} from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { Role } from "@/server/models/role";
import { canManageRole } from "@/server/services/access-control";
import { isValidObjectId } from "mongoose";
import bcrypt from "bcryptjs";

/** Fields a caller may set when creating a user. Everything else (isDeleted, createdBy, etc.) is system-managed. */
const CREATABLE_FIELDS = [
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

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("user.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, skip, search } = parsePaginationParams(params);

  const filter: Record<string, unknown> = { isDeleted: { $ne: true } };
  if (search.trim()) {
    const re = prefixRegex(search);
    filter.$or = [{ name: re }, { email: re }];
  }

  const [data, total] = await Promise.all([
    User.find(filter).populate("role", "name code").sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ]);

  return paginatedResponse(data, total, page, limit);
}

export async function POST(req: NextRequest) {
  await connectDB();
  const authUser = await getAuthenticatedUser();
  if (!authUser) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!authUser.permissions.includes("user.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  try {
    const rawBody = await req.json();

    if (!rawBody.password || String(rawBody.password).length < 8) {
      return errorResponse("Password is required and must be at least 8 characters", "WEAK_PASSWORD", 400);
    }

    const body: Record<string, unknown> = {};
    for (const field of CREATABLE_FIELDS) {
      if (rawBody[field] !== undefined) body[field] = rawBody[field];
    }

    // You can only create accounts with access you hold yourself.
    const role = isValidObjectId(body.role) ? await Role.findOne({ _id: body.role, isDeleted: { $ne: true } }).lean() : null;
    if (!role) return errorResponse("Choose a role", "VALIDATION_ERROR", 400);
    if (!canManageRole(authUser, role))
      return errorResponse("You can't give someone a role with more access than your own", "FORBIDDEN", 403);

    const hashedPassword = await bcrypt.hash(body.password as string, 12);

    const newUser = await User.create({
      ...body,
      password: hashedPassword,
      isDeleted: false,
      createdBy: authUser.id,
    });

    await createAuditLog({
      userId: authUser.id,
      action: "create",
      module: "users",
      recordId: newUser._id.toString(),
      newValue: { name: body.name, email: body.email, role: body.role },
    });

    const result = newUser.toObject();
    delete (result as Record<string, unknown>).password;
    return successResponse(result, 201);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Create failed";
    if (msg.includes("E11000")) return errorResponse("Email already exists", "DUPLICATE", 409);
    return errorResponse(msg, "CREATE_ERROR", 400);
  }
}
