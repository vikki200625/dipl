import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { Category } from "@/server/models/category";
import { getAuthenticatedUser, errorResponse, successResponse, paginatedResponse, parsePaginationParams } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { MATERIAL_CODE_RE, normalizeCode } from "@/server/services/material-code";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, sort, search, skip } = parsePaginationParams(params);

  const filter: Record<string, unknown> = { isDeleted: { $ne: true } };
  if (search.trim()) filter.name = { $regex: `^${search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, $options: "i" };

  const safeSort = /^-?[a-zA-Z0-9_.]+$/.test(sort) ? sort : "name";
  const [data, total] = await Promise.all([
    Category.find(filter).populate("parent").sort(safeSort || "name").skip(skip).limit(limit).lean(),
    Category.countDocuments(filter),
  ]);
  return paginatedResponse(data, total, page, limit);
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  try {
    const body = await req.json();
    const name = String(body.name ?? "").trim();
    if (!name) return errorResponse("Name is required", "VALIDATION_ERROR", 400);

    // A category MUST have a short code that will prefix its materials' SKUs.
    const code = normalizeCode(String(body.code ?? ""));
    if (!code) return errorResponse("Code is required (short prefix, e.g. VLV)", "VALIDATION_ERROR", 400);
    if (!MATERIAL_CODE_RE.test(code)) {
      return errorResponse("Code must be 2-6 letters/digits, start with a letter (e.g. VLV, CPVC)", "VALIDATION_ERROR", 400);
    }

    // Unique (case-insensitive) name and code.
    const nameClash = await Category.findOne({ name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } });
    if (nameClash) return errorResponse("A category with that name already exists", "DUPLICATE", 409);
    const codeClash = await Category.findOne({ code });
    if (codeClash) return errorResponse(`Code "${code}" is already used by "${codeClash.name}"`, "DUPLICATE", 409);

    const doc = await Category.create({
      name,
      code,
      parent: body.parent || undefined,
      description: body.description ? String(body.description).trim() : undefined,
      isDeleted: false,
    });

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "categories",
      recordId: doc._id.toString(),
      newValue: { name, code },
    });

    return successResponse(doc, 201);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Create failed";
    if (msg.includes("duplicate key") || msg.includes("E11000")) return errorResponse("Duplicate entry", "DUPLICATE", 409);
    return errorResponse(msg, "CREATE_ERROR", 400);
  }
}
