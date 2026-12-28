import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { consumeLots } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import * as X from "@/lib/exact-money";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { recordMaterialChange } from "@/server/services/project-changes";

/**
 * Issue our own stock to a project at DIPL's cost, without charging the client.
 * Unlike a vendor PO, the material comes out of quantityToDispatch here, and
 * the actual cost is taken from the price lots the stock was received at.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const project = await Project.findOne({ _id: id, isDeleted: { $ne: true } });
  if (!project) return errorResponse("Project not found", "NOT_FOUND", 404);

  // Project Managers may only issue against the projects assigned to them.
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === id))
    return errorResponse("Project not found", "NOT_FOUND", 404);

  const body = await req.json();
  if (!mongoose.isValidObjectId(body.material)) return errorResponse("Choose a material", "VALIDATION_ERROR", 400);
  const quantity = Number(body.quantity);
  if (!Number.isFinite(quantity) || !(quantity > 0)) return errorResponse("Quantity must be a finite number above zero", "VALIDATION_ERROR", 400);
  const pieces = parsePieces(body.pieces);
  if (pieces === null) return errorResponse(PIECES_ERROR, "VALIDATION_ERROR", 400);
  const typedRate = Number(body.rate);
  if (!Number.isFinite(typedRate) || !(typedRate >= 0)) return errorResponse("Cost rate must be a finite non-negative number", "VALIDATION_ERROR", 400);

  const material = await Material.findOne({ _id: body.material, isActive: { $ne: false } }).lean();
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  const log = await InventoryLog.findOne({ material: material._id });
  if ((log?.quantityToDispatch ?? 0) < quantity)
    return errorResponse(`Only ${log?.quantityToDispatch ?? 0} is available to issue`, "INSUFFICIENT_STOCK", 400);

  const now = new Date(body.date) instanceof Date && body.date ? new Date(body.date) : new Date();
  const referenceNo = typeof body.referenceNo === "string" ? body.referenceNo.trim().slice(0, 200) || undefined : undefined;
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) || undefined : undefined;

  try {
    // Reserve the stock atomically FIRST — before anything irreversible (lot consumption,
    // the site-log entry) runs — so two concurrent issues of the same near-exhausted
    // material can't both pass the read-check above and both succeed.
    if (!log) return errorResponse("No stock record exists for this material", "VALIDATION_ERROR", 400);
    const taken = await InventoryLog.updateOne(
      { _id: log._id, quantityToDispatch: { $gte: quantity } },
      { $inc: { quantityToDispatch: -quantity } }
    );
    if (taken.modifiedCount !== 1)
      return errorResponse("Stock changed before this could be issued; try again", "INSUFFICIENT_STOCK", 409);

    const bands = await consumeLots(material._id, quantity, String(typedRate));
    await refreshStockValue(material._id);

    // FIFO, one row per price batch, each at its exact rate. Nothing is averaged.
    const batches = bands.length
      ? bands.map((b) => ({ quantity: b.quantity, rate: b.rateExact ?? String(b.rate), value: b.valueExact ?? String(b.value), priceBands: [{ ...b, date: now }] }))
      : [{ quantity, rate: X.toText(X.exact(typedRate)), value: X.toText(X.mul(X.exact(quantity), X.exact(typedRate))), priceBands: [] }];

    const mark = pieces && takesPieces(material.unit, material.name) ? { pieces, piecesFor: quantity, sendId: new mongoose.Types.ObjectId().toString() } : {};
    const entries = [];
    for (const batch of batches)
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
          billingType: "non-billable",
          complimentary: true,
          source: "inventory",
          referenceNo,
          date: now,
          deliveryStatus: "delivered",
          deliveredAt: now,
          deliveredBy: mongoose.isValidObjectId(user.id) ? new mongoose.Types.ObjectId(user.id) : undefined,
          note,
          createdBy: user.id,
        })
      );
    const entry = entries[0];
    const rate = batches[0].rate;

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "project_site_logs",
      recordId: entry._id.toString(),
      newValue: {
        project: project._id.toString(),
        material: material.productId,
        quantity,
        billingType: "non-billable",
        source: "inventory",
        rate,
      },
    });

    await recordMaterialChange({ project: project._id, kind: "received", item: material._id, quantity, userId: user.id });

    return successResponse(entry, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not issue the material.";
    return errorResponse(message, "ISSUE_ERROR", 500);
  }
}
