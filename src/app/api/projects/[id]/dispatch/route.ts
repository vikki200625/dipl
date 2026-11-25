import { NextRequest, after } from "next/server";
import mongoose from "mongoose";
import { notifyInTransit } from "@/server/services/whatsapp";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { MaterialShortage } from "@/server/models/material-shortage";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

/**
 * Raises a material requirement against this project, or (requestOnly:
 * false) sends it straight out of inventory.
 *
 * requestOnly true  → logs the need as "requested". Nothing leaves inventory
 *                      yet; it shows up on the Dispatches page waiting to be
 *                      sent (see /api/dispatches/[id]/send).
 * requestOnly false → takes the quantity off the material's
 *                      quantityToDispatch right away and starts the entry at
 *                      "in_transit" — it only counts toward the project's
 *                      Allocated total once delivery is confirmed
 *                      (see /api/dispatches/[id]/deliver).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const project = await Project.findOne({ _id: id, isDeleted: { $ne: true } });
  if (!project) return errorResponse("Project not found", "NOT_FOUND", 404);

  const body = await req.json();
  if (!mongoose.isValidObjectId(body.material)) return errorResponse("Choose a material", "VALIDATION_ERROR", 400);
  const quantity = Number(body.quantity);
  if (!(quantity > 0)) return errorResponse("Quantity must be above zero", "VALIDATION_ERROR", 400);

  const requestOnly = body.requestOnly === true;
  // Raising a requirement only reserves stock and doesn't move anything, so it needs the
  // lighter purchase-request permission; an actual warehouse dispatch still needs inventory.issue.
  const requiredPermission = requestOnly ? "purchase_request.create" : "inventory.issue";
  if (!user.permissions.includes(requiredPermission)) return errorResponse("Forbidden", "FORBIDDEN", 403);

  // Billing nature is set here, once, and never inferred from a price. `complimentary`
  // is the legacy flag sent by the Additional-materials UI, so keep accepting it.
  if (body.billingType !== undefined && body.billingType !== "billable" && body.billingType !== "non-billable")
    return errorResponse("Invalid billing type", "VALIDATION_ERROR", 400);
  const nonBillable = body.complimentary === true || body.billingType === "non-billable";
  const billingType = nonBillable ? "non-billable" : "billable";
  const referenceNo = typeof body.referenceNo === "string" ? body.referenceNo.trim().slice(0, 200) || undefined : undefined;

  const material = await Material.findOne({ _id: body.material, isActive: { $ne: false } }).lean();
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  if (requestOnly && !body.expectedDate) return errorResponse("Expected delivery date is required", "VALIDATION_ERROR", 400);

  const log = await InventoryLog.findOne({ material: material._id });
  const available = log?.quantityToDispatch ?? 0;
  // Non-billable material is always zero-rated — a client-supplied rate is ignored.
  const typedRate = body.rate === undefined || body.rate === null || body.rate === "" ? NaN : Number(body.rate);
  const rate = nonBillable ? 0 : typedRate >= 0 ? typedRate : (log?.purchasePrice ?? 0);

  try {
    // A requirement reserves what inventory can give (quantityToDispatch, never the received total);
    // whatever it can't cover becomes a shortage for Procurement to order.
    let reserve = quantity;
    if (requestOnly) {
      reserve = 0;
      if (log && available > 0) {
        const want = Math.min(quantity, available);
        const taken = await InventoryLog.updateOne(
          { _id: log._id, quantityToDispatch: { $gte: want } },
          { $inc: { quantityToDispatch: -want } }
        );
        if (taken.modifiedCount === 1) reserve = want;
      }
    }
    const shortQty = requestOnly ? quantity - reserve : 0;

    // The project line is the record of what was asked for, so it is always created —
    // even when stock can cover none of it. The uncovered part also becomes a shortage.
    const entryQty = requestOnly && reserve === 0 ? quantity : reserve;
    const entry = await ProjectSiteLog.create({
      project: project._id,
      material: material._id,
      productId: material.productId,
      type: "dispatch",
      quantity: entryQty,
      rate,
      value: entryQty * rate,
      date: new Date(),
      deliveryStatus: requestOnly ? "requested" : "in_transit",
      reserved: requestOnly && reserve > 0,
      expectedDate: requestOnly && body.expectedDate ? new Date(body.expectedDate) : undefined,
      complimentary: nonBillable,
      billingType,
      referenceNo,
      note: body.note,
      createdBy: user.id,
    });

    if (!requestOnly && log) {
      await InventoryLog.updateOne({ _id: log._id }, { $inc: { quantityToDispatch: -quantity } });
    }
    if (!requestOnly) {
      const entryId = entry._id;
      after(() => notifyInTransit([entryId]));
    }

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "project_site_logs",
      recordId: entry._id.toString(),
      newValue: {
        project: project._id.toString(), material: material.productId, quantity: entryQty,
        billingType, ...(referenceNo ? { referenceNo } : {}),
      },
    });

    let shortage = null;
    if (shortQty > 0) {
      shortage = await MaterialShortage.create({
        project: project._id,
        material: material._id,
        productId: material.productId,
        name: material.name,
        unit: material.unit,
        requiredQty: quantity,
        availableQty: reserve,
        quantity: shortQty,
        expectedDate: body.expectedDate ? new Date(body.expectedDate) : undefined,
        createdBy: user.id,
      });
      await createAuditLog({
        userId: user.id,
        action: "create",
        module: "material_shortages",
        recordId: shortage._id.toString(),
        newValue: { project: project._id.toString(), material: material.productId, short: shortQty },
      });
    }

    return successResponse({ entry, shortage, reserved: reserve, short: shortQty }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not dispatch the material.";
    return errorResponse(message, "DISPATCH_ERROR", 500);
  }
}
