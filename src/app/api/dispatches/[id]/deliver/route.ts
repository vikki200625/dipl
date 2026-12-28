import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog, type IPriceBand } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { recordMaterialChange } from "@/server/services/project-changes";
import * as X from "@/lib/exact-money";
import { bandOf, rowFromBand, splitPriceBands } from "@/server/services/price-bands";
import { presentFor } from "@/server/services/project-access";

const EPS = 1e-6;

/**
 * Confirms a dispatch has arrived at site. Stock already left inventory at
 * dispatch time — this is the step that makes it count toward the project's
 * Allocated total.
 *
 * The receiver can confirm less than what was sent (short delivery): the
 * confirmed quantity is marked delivered, and the rest is split into a new
 * entry that stays "in_transit" so the shortfall keeps showing up as
 * outstanding instead of being silently counted as fully arrived.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  // Confirming arrival at site is done either by the warehouse/inventory team
  // (inventory.receive) or by the project in-charge who raised the requirement
  // (purchase_request.create).
  if (!user.permissions.includes("inventory.receive") && !user.permissions.includes("purchase_request.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const existing = await ProjectSiteLog.findOne({ _id: id, type: "dispatch" });
  if (!existing) return errorResponse("Dispatch not found", "NOT_FOUND", 404);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === String(existing.project)))
    return errorResponse("Dispatch not found", "NOT_FOUND", 404);
  if (existing.deliveryStatus === "delivered")
    return errorResponse("This dispatch was already marked delivered", "ALREADY_DELIVERED", 409);
  // A requested requirement must be physically sent (see /send) before it can be
  // confirmed as delivered — jumping straight from "requested" skips that check.
  if (existing.deliveryStatus !== "in_transit")
    return errorResponse("This dispatch must be sent before it can be marked delivered", "NOT_IN_TRANSIT", 409);

  const body = await req.json().catch(() => ({}));
  const fullQty = existing.quantity;
  let arrivedQty = fullQty;
  if (body?.quantity !== undefined && body.quantity !== null && body.quantity !== "") {
    arrivedQty = Number(body.quantity);
    if (!Number.isFinite(arrivedQty) || arrivedQty <= 0)
      return errorResponse("Enter a valid received quantity", "VALIDATION_ERROR", 400);
    if (arrivedQty > fullQty + EPS)
      return errorResponse(`Only ${fullQty} was dispatched — can't confirm more than that`, "VALIDATION_ERROR", 400);
  }
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  const isShort = arrivedQty < fullQty - EPS;
  const shortfallQty = isShort ? fullQty - arrivedQty : 0;

  const deliveredAt = new Date();
  const deliveredBy = mongoose.isValidObjectId(user.id) ? new mongoose.Types.ObjectId(user.id) : undefined;
  // Freeze the arrival day onto each price band so the day/price pair is kept
  // permanently, even if the requirement was raised days earlier.
  // The document is not lean, so each band is a subdocument: turn it into a plain object first or
  // spreading it would lose its rate and quantity.
  const priceBands = (existing.priceBands ?? []).map((b: IPriceBand) => ({
    ...((b as unknown as { toObject?: () => IPriceBand }).toObject?.() ?? b),
    date: deliveredAt,
  }));

  if (!isShort) {
    const entry = await ProjectSiteLog.findOneAndUpdate(
      { _id: id, type: "dispatch", deliveryStatus: "in_transit" },
      {
        $set: {
          deliveryStatus: "delivered",
          deliveredAt,
          priceBands,
          ...(note ? { note: [existing.note, note].filter(Boolean).join(" · ") } : {}),
          ...(deliveredBy ? { deliveredBy } : {}),
        },
      },
      { new: true }
    );
    if (!entry)
      return errorResponse("This dispatch was already sent on or delivered", "ALREADY_DELIVERED", 409);

    await createAuditLog({
      userId: user.id,
      action: "update",
      module: "project_site_logs",
      recordId: entry._id.toString(),
      newValue: { deliveryStatus: "delivered" },
    });
    await recordMaterialChange({ project: existing.project, kind: "received", item: existing.material, quantity: fullQty, userId: user.id });

    const populated = await ProjectSiteLog.findById(id)
      .populate("project", "projectId name")
      .populate("material", "name category make size unit")
      .lean();

    return successResponse(presentFor(user, populated));
  }

  // Short delivery: split what actually arrived from what's still outstanding.
  // The arrived slice is marked delivered on this entry; the rest becomes a
  // new "in_transit" entry so it keeps showing up as owed, instead of this
  // dispatch either vanishing (if we'd marked it fully delivered) or the
  // part that did arrive staying stuck as pending (if we'd left it alone).
  // Each price batch stays its own row at its exact rate — nothing is averaged.
  const { taken, left } = splitPriceBands(priceBands, arrivedQty, existing.rateExact ?? String(existing.rate));
  // The outstanding quantity must be fully recorded before anything is written: any part the
  // batches don't cover takes the dispatch's own rate, so no quantity can go missing.
  const leftQty = left.reduce((s, b) => X.add(s, X.exact(b.quantity)), X.exact(0));
  const missingQty = X.sub(X.exact(fullQty), X.exact(arrivedQty));
  const uncovered = X.sub(missingQty, leftQty);
  if (X.cmp(uncovered, X.exact(0)) > 0) left.push(bandOf(uncovered, X.exact(existing.rateExact ?? String(existing.rate))));
  if (taken.length === 0) return errorResponse("Could not read the price batches for this dispatch", "VALIDATION_ERROR", 409);
  const shortNote = [
    `Short delivery: ${arrivedQty} of ${fullQty} confirmed arrived on ${deliveredAt.toISOString().slice(0, 10)}; ${shortfallQty} still outstanding.`,
    note,
  ]
    .filter(Boolean)
    .join(" · ");

  const entry = await ProjectSiteLog.findOneAndUpdate(
    { _id: id, type: "dispatch", deliveryStatus: "in_transit" },
    {
      $set: {
        deliveryStatus: "delivered",
        deliveredAt,
        ...rowFromBand(taken[0]),
        priceBands: [taken[0]],
        note: [existing.note, shortNote].filter(Boolean).join(" · "),
        ...(deliveredBy ? { deliveredBy } : {}),
      },
    },
    { new: true }
  );
  if (!entry)
    return errorResponse("This dispatch was already sent on or delivered", "ALREADY_DELIVERED", 409);

  // Extra batches that arrived become their own delivered rows.
  for (const b of taken.slice(1)) {
    const base = existing.toObject() as Record<string, unknown>;
    for (const k of ["_id", "createdAt", "updatedAt", "__v"]) delete base[k];
    await ProjectSiteLog.create({ ...base, ...rowFromBand(b), deliveryStatus: "delivered", deliveredAt, ...(deliveredBy ? { deliveredBy } : {}) });
  }

  // Outstanding batches stay in transit, one row per batch.
  const shortfallRows = [];
  for (const b of left) {
    shortfallRows.push(
      await ProjectSiteLog.create({
        project: existing.project,
        material: existing.material,
        productId: existing.productId,
        type: "dispatch",
        ...rowFromBand(b),
        pieces: existing.pieces,
        piecesFor: existing.piecesFor,
        sendId: existing.sendId,
        date: existing.date,
        deliveryStatus: "in_transit",
        billingType: existing.billingType,
        complimentary: existing.complimentary,
        source: existing.source,
        vendor: existing.vendor,
        referenceNo: existing.referenceNo,
        deliveryReceipt: existing.deliveryReceipt,
        shortfall: true,
        note: shortNote,
        createdBy: mongoose.isValidObjectId(user.id) ? user.id : undefined,
      })
    );
  }
  if (shortfallRows.length === 0)
    return errorResponse("The outstanding quantity could not be recorded; nothing was changed for it", "INTERNAL", 500);
  const shortfallEntry = shortfallRows[0];

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "project_site_logs",
    recordId: entry._id.toString(),
    newValue: { deliveryStatus: "delivered", quantity: arrivedQty, shortfall: shortfallQty, shortfallEntry: shortfallEntry._id.toString() },
  });
  await recordMaterialChange({
    project: existing.project,
    kind: "received",
    item: existing.material,
    quantity: arrivedQty,
    short: shortfallQty,
    userId: user.id,
  });

  const populated = await ProjectSiteLog.findById(id)
    .populate("project", "projectId name")
    .populate("material", "name category make size unit")
    .lean();

  return successResponse(presentFor(user, { ...populated, shortfallQty }));
}
