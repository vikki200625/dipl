import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog, type IPriceBand } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

const EPS = 1e-6;

/** Takes `takeQty` off the front of a set of price bands (FIFO), splitting the band it lands in. */
function splitPriceBands(bands: IPriceBand[], takeQty: number, fallbackRate: number): { taken: IPriceBand[]; left: IPriceBand[] } {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  if (!bands || bands.length === 0) {
    return { taken: takeQty > EPS ? [{ rate: fallbackRate, quantity: takeQty, value: r2(takeQty * fallbackRate) }] : [], left: [] };
  }
  let remaining = takeQty;
  const taken: IPriceBand[] = [];
  const left: IPriceBand[] = [];
  for (const b of bands) {
    const take = remaining > EPS ? Math.min(b.quantity, remaining) : 0;
    if (take > EPS) taken.push({ ...b, quantity: take, value: r2(take * b.rate) });
    remaining -= take;
    const rest = b.quantity - take;
    if (rest > EPS) left.push({ ...b, quantity: rest, value: r2(rest * b.rate) });
  }
  return { taken, left };
}

function weightedRate(bands: IPriceBand[], fallback: number) {
  const qty = bands.reduce((s, b) => s + b.quantity, 0);
  if (qty <= EPS) return fallback;
  return bands.reduce((s, b) => s + b.value, 0) / qty;
}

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
  const priceBands = (existing.priceBands ?? []).map((b: IPriceBand) => ({ ...b, date: deliveredAt }));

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

    const populated = await ProjectSiteLog.findById(id)
      .populate("project", "projectId name")
      .populate("material", "name category make size unit")
      .lean();

    return successResponse(populated);
  }

  // Short delivery: split what actually arrived from what's still outstanding.
  // The arrived slice is marked delivered on this entry; the rest becomes a
  // new "in_transit" entry so it keeps showing up as owed, instead of this
  // dispatch either vanishing (if we'd marked it fully delivered) or the
  // part that did arrive staying stuck as pending (if we'd left it alone).
  const { taken, left } = splitPriceBands(priceBands, arrivedQty, existing.rate);
  const arrivedRate = weightedRate(taken, existing.rate);
  const arrivedValue = Math.round(taken.reduce((s, b) => s + b.value, 0) * 100) / 100;
  const shortRate = weightedRate(left, existing.rate);
  const shortValue = Math.round(left.reduce((s, b) => s + b.value, 0) * 100) / 100;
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
        quantity: arrivedQty,
        rate: arrivedRate,
        value: arrivedValue,
        priceBands: taken,
        note: [existing.note, shortNote].filter(Boolean).join(" · "),
        ...(deliveredBy ? { deliveredBy } : {}),
      },
    },
    { new: true }
  );
  if (!entry)
    return errorResponse("This dispatch was already sent on or delivered", "ALREADY_DELIVERED", 409);

  const shortfallEntry = await ProjectSiteLog.create({
    project: existing.project,
    material: existing.material,
    productId: existing.productId,
    type: "dispatch",
    quantity: shortfallQty,
    rate: shortRate,
    value: shortValue,
    priceBands: left,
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
  });

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "project_site_logs",
    recordId: entry._id.toString(),
    newValue: { deliveryStatus: "delivered", quantity: arrivedQty, shortfall: shortfallQty, shortfallEntry: shortfallEntry._id.toString() },
  });

  const populated = await ProjectSiteLog.findById(id)
    .populate("project", "projectId name")
    .populate("material", "name category make size unit")
    .lean();

  return successResponse({ ...populated, shortfallQty });
}
