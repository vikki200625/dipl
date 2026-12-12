import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Category } from "@/server/models/category";
import { Material } from "@/server/models/material";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { MATERIAL_CODE_RE, normalizeCode, reseedMaterialCounter } from "@/server/services/material-code";

function isValidObjectId(id: string): boolean {
  return mongoose.Types.ObjectId.isValid(id);
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  const { id } = await params;
  if (!isValidObjectId(id)) return errorResponse("Invalid ID", "INVALID_ID", 400);
  const doc = await Category.findOne({ _id: id, isDeleted: { $ne: true } }).populate("parent").lean();
  if (!doc) return errorResponse("Not found", "NOT_FOUND", 404);
  return successResponse(doc);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.edit")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const { id } = await params;
  if (!isValidObjectId(id)) return errorResponse("Invalid ID", "INVALID_ID", 400);

  try {
    const previous = await Category.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
    if (!previous) return errorResponse("Not found", "NOT_FOUND", 404);

    const body = await req.json();
    const update: Record<string, unknown> = {};

    if (body.name !== undefined) {
      const name = String(body.name ?? "").trim();
      if (!name) return errorResponse("Name is required", "VALIDATION_ERROR", 400);
      const nameClash = await Category.findOne({
        _id: { $ne: id },
        name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
      });
      if (nameClash) return errorResponse("A category with that name already exists", "DUPLICATE", 409);
      update.name = name;
    }

    if (body.code !== undefined) {
      const code = normalizeCode(String(body.code ?? ""));
      if (!code) return errorResponse("Code is required", "VALIDATION_ERROR", 400);
      if (!MATERIAL_CODE_RE.test(code)) {
        return errorResponse("Code must be 2-6 letters/digits, start with a letter", "VALIDATION_ERROR", 400);
      }
      if (code !== previous.code) {
        // Changing the code would orphan existing SKUs; block if any material uses this category.
        const nameToCheck = (update.name as string) ?? previous.name;
        const used = await Material.countDocuments({
          category: { $regex: `^${nameToCheck.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
        });
        if (used > 0) {
          return errorResponse(
            `Can't change code "${previous.code}" → "${code}": ${used} material(s) already use prefix "${previous.code}".`,
            "CODE_LOCKED",
            409
          );
        }
        const codeClash = await Category.findOne({ _id: { $ne: id }, code });
        if (codeClash) return errorResponse(`Code "${code}" is already used by "${codeClash.name}"`, "DUPLICATE", 409);
        update.code = code;
      }
    }

    if (body.parent !== undefined) update.parent = body.parent || undefined;
    if (body.description !== undefined) update.description = body.description ? String(body.description).trim() : undefined;

    const doc = await Category.findByIdAndUpdate(id, { $set: update }, { new: true, runValidators: true }).lean();

    if (update.code) await reseedMaterialCounter(update.code as string);

    await createAuditLog({
      userId: user.id,
      action: "update",
      module: "categories",
      recordId: id,
      previousValue: previous as unknown as Record<string, unknown>,
      newValue: update,
    });

    return successResponse(doc);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    if (msg.includes("duplicate key") || msg.includes("E11000")) return errorResponse("Duplicate entry", "DUPLICATE", 409);
    return errorResponse(msg, "UPDATE_ERROR", 400);
  }
}
