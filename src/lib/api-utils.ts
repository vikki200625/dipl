import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { connectDB } from "@/server/db/connection";
import type { Permission } from "@/config/permissions";

export function successResponse(data: unknown, status = 200) {
  return NextResponse.json({ success: true, data }, { status });
}

export function errorResponse(message: string, code: string, status = 400) {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status }
  );
}

export function paginatedResponse(
  data: unknown[],
  total: number,
  page: number,
  limit: number
) {
  return NextResponse.json({
    success: true,
    data,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
  });
}

export async function getAuthenticatedUser() {
  const session = await auth();
  if (!session?.user) return null;
  return session.user;
}

export function hasPermission(
  userPermissions: string[],
  required: Permission
): boolean {
  return userPermissions.includes(required);
}

export async function withAuth(
  handler: (user: NonNullable<Awaited<ReturnType<typeof getAuthenticatedUser>>>) => Promise<NextResponse>,
  requiredPermission?: Permission
) {
  await connectDB();
  const user = await getAuthenticatedUser();

  if (!user) {
    return errorResponse("Authentication required", "UNAUTHORIZED", 401);
  }

  if (requiredPermission && !hasPermission(user.permissions, requiredPermission)) {
    return errorResponse("Insufficient permissions", "FORBIDDEN", 403);
  }

  return handler(user);
}

export function parsePaginationParams(searchParams: URLSearchParams) {
  const rawPage = parseInt(searchParams.get("page") || "1", 10);
  const rawLimit = parseInt(searchParams.get("limit") || "20", 10);
  const page = Math.max(1, Number.isFinite(rawPage) ? rawPage : 1);
  const limit = Math.min(500, Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 20));
  const sort = searchParams.get("sort") || "-createdAt";
  const search = searchParams.get("search") || "";

  return { page, limit, sort, search, skip: (page - 1) * limit };
}

/** Escapes a string for safe use inside a RegExp (prevents ReDoS / regex injection via $regex filters). */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Case-insensitive prefix matcher for search inputs.
 * Anchoring at ^ means typing a single letter returns every record that starts
 * with it, instead of forcing the user to type the whole value to get a hit.
 */
export function prefixRegex(value: string) {
  return { $regex: `^${escapeRegex(value.trim())}`, $options: "i" };
}
