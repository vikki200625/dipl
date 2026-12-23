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
  // No role means the account was deactivated, or its role deleted, after this session began.
  if (!session?.user?.role) return null;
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

/** Case-insensitive substring matcher — `Equal Tee`, `Tee` and `030` all hit "CPVC Equal Tee" / "CPVC-030". */
export function containsRegex(value: string) {
  return { $regex: escapeRegex(value.trim()), $options: "i" };
}

/**
 * Contains matcher for product-code fields: an alphanumeric token mixing letters
 * and digits may omit the separator, so "CPVC030" still hits productId "CPVC-030"
 * (each character optionally followed by a hyphen). Anything else is plain contains.
 */
export function codeContainsRegex(value: string) {
  const token = value.trim();
  if (/^[A-Za-z0-9]+$/.test(token) && /[A-Za-z]/.test(token) && /\d/.test(token)) {
    return { $regex: token.split("").map(escapeRegex).join("-?"), $options: "i" };
  }
  return containsRegex(token);
}

/**
 * Tokenised contains-filter for search boxes: every whitespace-separated token
 * must match at least one of `fields` (AND across tokens, OR across fields), so
 * "CPVC 030", "Equal Tee" and "CPVC Equal Tee 3/4" all narrow correctly instead
 * of demanding the query be a prefix of one whole field. Returns null for a
 * blank query. Field names may be dotted (e.g. "mat.name") for aggregations.
 */
export function searchCondition(fields: string[], value: string): Record<string, unknown> | null {
  const tokens = value.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const perToken = tokens.map((token) => ({
    $or: fields.map((field) => ({
      [field]: field.endsWith("productId") ? codeContainsRegex(token) : containsRegex(token),
    })),
  }));
  return perToken.length === 1 ? perToken[0] : { $and: perToken };
}
