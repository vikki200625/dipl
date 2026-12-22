import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { Project } from "@/server/models/project";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { receiveLot } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";

/**
 * Adds quantity to a material already in the catalogue — stock coming back in
 * outside the normal vendor-delivery flow (returned from a project site, a
 * correction, etc). Always increases stock; never used to remove it.
 */
export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.adjust")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();
  if (!mongoose.isValidObjectId(body.material)) return errorResponse("Choose a material", "VALIDATION_ERROR", 400);
  const quantity = Number(body.quantity);
  if (!(quantity > 0)) return errorResponse("Quantity must be above zero", "VALIDATION_ERROR", 400);

  const reason = body.reason === "project_return" ? "project_return" : body.reason === "other" ? "other" : null;
  if (!reason) return errorResponse("Choose a reason", "VALIDATION_ERROR", 400);

  const note = typeof body.note === "string" ? body.note.trim() : "";

  // "Returned from project" either names a real project, or (when the project isn't in the
  // list, e.g. one that's closed or outside this system) falls back to a free-text source.
  let project = null;
  if (reason === "project_return") {
    if (body.project) {
      if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);
      project = await Project.findOne({ _id: body.project, isDeleted: { $ne: true } }).lean();
      if (!project) return errorResponse("Project not found", "NOT_FOUND", 404);
    } else if (!note) {
      return errorResponse("Choose a project, or name the source", "VALIDATION_ERROR", 400);
    }
  }

  if (reason === "other" && !note) return errorResponse("Add a reason", "VALIDATION_ERROR", 400);

  const material = await Material.findOne({ _id: body.material, isActive: true });
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  let log = await InventoryLog.findOne({ material: material._id });
  if (!log) {
    log = new InventoryLog({
      material: material._id,
      productId: material.productId,
      sheet: material.sheet,
      quantity: 0,
      quantityToDispatch: 0,
      purchasePrice: 0,
      totalValue: 0,
      addedAt: new Date(),
    });
  }
  log.quantity += quantity;
  log.quantityToDispatch += quantity;
  await log.save();
  // Stock added here is a price batch of its own, at the price in effect (exact), so it is costed FIFO like a receipt.
  await receiveLot({
    material: material._id,
    productId: material.productId,
    quantity,
    rate: log.purchasePriceExact ?? log.purchasePrice,
    referenceNo: reason === "project_return" ? (project ? `Return from ${(project as { name: string }).name}` : note || "Return from project") : note || "Manual add",
  });
  await refreshStockValue(material._id);

  await createAuditLog({
    userId: user.id,
    action: "adjust",
    module: "materials",
    recordId: material._id.toString(),
    newValue: {
      material: material.productId,
      quantity,
      reason,
      project: project ? (project as { name: string }).name : undefined,
      note: note || undefined,
    },
  });

  return successResponse({ ok: true, quantity: log.quantity, quantityToDispatch: log.quantityToDispatch });
}
