import { NextRequest, after } from "next/server";
import mongoose from "mongoose";
import { notifyInTransit } from "@/server/services/whatsapp";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { RequirementApproval } from "@/server/models/requirement-approval";
import { boqExcess, raiseRequirement } from "@/server/services/requirements";
import { consumeLots } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import * as X from "@/lib/exact-money";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { recordMaterialChange } from "@/server/services/project-changes";
import { presentFor } from "@/server/services/project-access";

/**
 * Raises a material requirement against this project, or (requestOnly:
 * false) sends it straight out of inventory.
 *
 * requestOnly true  → logs the need as "requested". Nothing leaves inventory
 *                      yet; it shows up on the Dispatches page waiting to be
 *                      sent (see /api/dispatches/send). If it would take the
 *                      project over its BOQ, or isn't on the BOQ, it is held for approval instead,
 *                      and only becomes "requested" once approved.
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

  // Project Managers may only dispatch against the projects assigned to them.
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === id))
    return errorResponse("Project not found", "NOT_FOUND", 404);

  const body = await req.json();
  if (!mongoose.isValidObjectId(body.material)) return errorResponse("Choose a material", "VALIDATION_ERROR", 400);
  const quantity = Number(body.quantity);
  if (!(quantity > 0)) return errorResponse("Quantity must be above zero", "VALIDATION_ERROR", 400);

  const pieces = parsePieces(body.pieces);
  if (pieces === null) return errorResponse(PIECES_ERROR, "VALIDATION_ERROR", 400);

  const requestOnly = body.requestOnly === true;
  // Raising a requirement only reserves stock and doesn't move anything, so it needs the
  // lighter purchase-request permission; an actual warehouse dispatch still needs inventory.issue.
  const requiredPermission = requestOnly ? "purchase_request.create" : "inventory.issue";
  if (!user.permissions.includes(requiredPermission)) return errorResponse("Forbidden", "FORBIDDEN", 403);

  if (body.billingType !== undefined && body.billingType !== "billable" && body.billingType !== "non-billable")
    return errorResponse("Invalid billing type", "VALIDATION_ERROR", 400);

  const material = await Material.findOne({ _id: body.material, isActive: { $ne: false } }).lean();
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  // Billing nature is set here, once, and never inferred from a price. An explicit
  // pick on the request wins (requirement lines carry one); otherwise the line
  // inherits the material's own catalogue marking, so a direct dispatch of a
  // non-billable item is not silently stamped billable. `complimentary` is the
  // legacy flag sent by the Additional-materials UI, so keep accepting it.
  const requestedBilling =
    body.billingType === "billable" || body.billingType === "non-billable"
      ? body.billingType
      : body.complimentary === true
        ? ("non-billable" as const)
        : undefined;
  const billingType = requestedBilling ?? (material.billingType === "non-billable" ? "non-billable" : "billable");
  const nonBillable = billingType === "non-billable";
  const referenceNo = typeof body.referenceNo === "string" ? body.referenceNo.trim().slice(0, 200) || undefined : undefined;
  const receiverName = typeof body.receiverName === "string" ? body.receiverName.trim().slice(0, 100) || undefined : undefined;
  const receiverPhone = typeof body.receiverPhone === "string" ? body.receiverPhone.trim().slice(0, 20) || undefined : undefined;

  let expectedDate: Date | undefined;
  if (requestOnly) {
    if (!body.expectedDate) return errorResponse("Expected delivery date is required", "VALIDATION_ERROR", 400);
    expectedDate = new Date(body.expectedDate);
    if (Number.isNaN(expectedDate.getTime())) return errorResponse("Invalid expected delivery date", "VALIDATION_ERROR", 400);
  }

  const log = await InventoryLog.findOne({ material: material._id });
  const available = log?.quantityToDispatch ?? 0;
  // The rate is DIPL's real cost either way: billing nature decides whether the
  // client is charged, never what the stock cost. Lots are drawn down below for
  // billable and non-billable alike so lot balances and price bands stay true.
  // Someone who can't see the catalogue's prices can't set one either: theirs is always the stock's own rate.
  const mayPrice = user.permissions.includes("product.view");
  const typedRate = !mayPrice || body.rate === undefined || body.rate === null || body.rate === "" ? NaN : Number(body.rate);
  const rate = Number.isFinite(typedRate) && typedRate >= 0 ? typedRate : (log?.purchasePrice ?? 0);

  if (requestOnly && expectedDate) {
    const note = typeof body.note === "string" ? body.note : undefined;
    try {
      const over = await boqExcess(project._id, material.productId, quantity);
      if (over) {
        const approval = await RequirementApproval.create({
          project: project._id,
          material: material._id,
          productId: material.productId,
          name: material.name,
          size: material.size,
          unit: material.unit,
          quantity,
          ...over,
          rate,
          billingType,
          expectedDate,
          note,
          createdBy: user.id,
        });
        await createAuditLog({
          userId: user.id,
          action: "create",
          module: "requirement_approvals",
          recordId: approval._id.toString(),
          newValue: { project: project._id.toString(), material: material.productId, quantity, ...over },
        });
        return successResponse({ needsApproval: true, approvalId: approval._id.toString(), ...over }, 202);
      }
      const raised = await raiseRequirement({
        project: project._id,
        material,
        quantity,
        rate,
        billingType,
        expectedDate,
        note,
        referenceNo,
        receiverName,
        receiverPhone,
        requestedBy: user.id,
      });
      return successResponse(presentFor(user, raised), 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not raise the requirement.";
      return errorResponse(message, "DISPATCH_ERROR", 500);
    }
  }

  // Direct dispatch must never exceed what inventory actually has on hand.
  if (!log) return errorResponse("No stock record exists for this material", "VALIDATION_ERROR", 400);
  if (available < quantity)
    return errorResponse(`Only ${available} ${material.unit} available to dispatch`, "INSUFFICIENT_STOCK", 400);

  try {
    // Take the stock atomically now, guarded against a concurrent dispatch dropping
    // it below zero between the earlier read and this write.
    const taken = await InventoryLog.updateOne(
      { _id: log._id, quantityToDispatch: { $gte: quantity } },
      { $inc: { quantityToDispatch: -quantity } }
    );
    if (taken.modifiedCount !== 1)
      return errorResponse("Insufficient stock available to dispatch this quantity", "INSUFFICIENT_STOCK", 409);

    // Draw down price lots as the stock leaves and keep the bands on the entry so the
    // project can show each purchase price separately.
    const bands = await consumeLots(material._id, quantity, rate);
    await refreshStockValue(material._id);

    // One row per price batch, FIFO: each row carries exactly one rate and its exact value,
    // so no average is ever stored or shown. Stock with no lot falls back to the rate in effect.
    const batches = bands.length
      ? bands.map((b) => ({ quantity: b.quantity, rate: b.rateExact ?? String(b.rate), value: b.valueExact ?? String(b.value), priceBands: [b] }))
      : [{ quantity, rate: X.toText(X.exact(rate)), value: X.toText(X.mul(X.exact(quantity), X.exact(rate))), priceBands: [] }];

    // Every row of this send carries the same hand-typed count, so documents can print it once.
    const mark = pieces && takesPieces(material.unit, material.name) ? { pieces, piecesFor: quantity, sendId: new mongoose.Types.ObjectId().toString() } : {};
    const entries = [];
    for (const batch of batches) {
      entries.push(
        await ProjectSiteLog.create({
          project: project._id,
          material: material._id,
          productId: material.productId,
          type: "dispatch",
          quantity: batch.quantity,
          ...mark,
          rate: Number(batch.rate),
          rateExact: batch.rate,
          value: Number(batch.value),
          valueExact: batch.value,
          priceBands: batch.priceBands,
          date: new Date(),
          deliveryStatus: "in_transit",
          complimentary: nonBillable,
          billingType,
          referenceNo,
          receiverName,
          receiverPhone,
          note: body.note,
          createdBy: user.id,
        })
      );
    }
    const entry = entries[0];

    const entryIds = entries.map((e) => e._id);
    after(() => notifyInTransit(entryIds));

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "project_site_logs",
      recordId: entry._id.toString(),
      newValue: {
        project: project._id.toString(), material: material.productId, quantity, ...(pieces ? { pieces } : {}),
        billingType, rows: entries.length, ...(referenceNo ? { referenceNo } : {}),
      },
    });

    await recordMaterialChange({ project: project._id, kind: "sent", item: material._id, quantity, userId: user.id });

    return successResponse(presentFor(user, { entry, entries }), 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not dispatch the material.";
    return errorResponse(message, "DISPATCH_ERROR", 500);
  }
}
