import { InventoryLog } from "@/server/models/inventory-log";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { consumeLots } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import { bandsRow, splitPriceBands } from "@/server/services/price-bands";
import { coverShortages } from "@/server/services/shortages";
import { createAuditLog } from "@/lib/audit";
import { recordMaterialChange } from "@/server/services/project-changes";
import * as X from "@/lib/exact-money";
import type { PieceMark } from "@/lib/pieces";

type Failure = { ok: false; status: number; code: string; message: string };

/**
 * Turns a "requested" material requirement into a real dispatch: takes the
 * quantity off the material's quantityToDispatch and moves it to "in_transit"
 * — the point at which it actually leaves the warehouse.
 *
 * The row's date becomes the day it was sent (the raise date is kept in requestedAt):
 * a challan lists everything dated its day, so goods sent later must not join a challan
 * that already went out with an earlier part of the same request.
 */
export async function markDispatchInTransit(id: string, userId: string, mark: PieceMark = {}): Promise<{ ok: true; entryIds: string[] } | Failure> {
  const entry = await ProjectSiteLog.findOne({ _id: id, type: "dispatch" });
  if (!entry) return { ok: false, status: 404, code: "NOT_FOUND", message: "Dispatch not found" };
  if (entry.deliveryStatus !== "requested")
    return { ok: false, status: 409, code: "ALREADY_DISPATCHED", message: "This has already been dispatched" };

  // Claim the entry atomically FIRST — before anything irreversible (lot consumption,
  // stock decrement) runs. This is the compare-and-set that stops two concurrent sends
  // of the same requirement from both passing the status check above and both consuming
  // real stock lots, with only one of them winning the later status write.
  const claimed = await ProjectSiteLog.findOneAndUpdate(
    { _id: entry._id, deliveryStatus: "requested" },
    {
      $set: {
        deliveryStatus: "in_transit",
        source: entry.source ?? "inventory",
        date: new Date(),
        requestedAt: entry.requestedAt ?? entry.date,
        ...mark,
      },
    },
    { new: true }
  );
  if (!claimed)
    return { ok: false, status: 409, code: "ALREADY_DISPATCHED", message: "This has already been dispatched" };

  // A reserved requirement already came off quantityToDispatch when it was raised.
  if (!entry.reserved) {
    const taken = await InventoryLog.updateOne(
      { material: entry.material, quantityToDispatch: { $gte: entry.quantity } },
      { $inc: { quantityToDispatch: -entry.quantity } }
    );
    if (taken.modifiedCount !== 1) {
      // Stock isn't there — revert the claim rather than leave an in_transit entry with
      // nothing decremented. Nothing irreversible has happened yet, so this is a clean abort.
      await ProjectSiteLog.updateOne({ _id: entry._id }, { $set: { deliveryStatus: "requested", date: entry.date }, $unset: { pieces: 1, piecesFor: 1, sendId: 1 } });
      return { ok: false, status: 409, code: "INSUFFICIENT_STOCK", message: "Not enough stock to send this quantity" };
    }
  }

  // Only now, after the claim and the stock decrement both succeeded, draw down price
  // lots — this is the one irreversible step, so it runs last and only once per entry.
  // Reserved requirements already had their lots consumed when raised.
  // FIFO, one row per price batch: the first batch stays on this entry and each further batch
  // becomes its own in-transit row with its exact rate. Nothing is averaged.
  const entryIds = [entry._id.toString()];
  if (!entry.reserved && !(entry.priceBands?.length ?? 0)) {
    const bands = await consumeLots(entry.material, entry.quantity, entry.rateExact ?? entry.rate);
    if (bands.length) {
      const [first, ...rest] = bands;
      await ProjectSiteLog.updateOne(
        { _id: entry._id },
        {
          $set: {
            quantity: first.quantity,
            rate: first.rate,
            rateExact: first.rateExact,
            value: first.value,
            valueExact: first.valueExact,
            priceBands: [first],
          },
        }
      );
      for (const b of rest) {
        const base = claimed.toObject() as Record<string, unknown>;
        for (const k of ["_id", "createdAt", "updatedAt", "__v"]) delete base[k];
        const extra = await ProjectSiteLog.create({
          ...base,
          quantity: b.quantity,
          rate: b.rate,
          rateExact: b.rateExact,
          value: b.value,
          valueExact: b.valueExact,
          priceBands: [b],
        });
        entryIds.push(extra._id.toString());
      }
    }
    await refreshStockValue(entry.material);
  }

  // This part had been waiting for stock, so Procurement no longer has to buy it.
  if (!entry.reserved) await coverShortages(entry.project, entry.material, entry.quantity);

  await createAuditLog({
    userId,
    action: "update",
    module: "project_site_logs",
    recordId: entry._id.toString(),
    newValue: { deliveryStatus: "in_transit" },
  });

  await recordMaterialChange({ project: entry.project, kind: "sent", item: entry.material, quantity: entry.quantity, userId });

  return { ok: true, entryIds };
}

/**
 * Sends part (or all) of a requested line. The part sent becomes its own in-transit row;
 * what is left stays on the original row as "requested", so it keeps showing as pending.
 */
export async function sendRequestedQuantity(id: string, quantity: number, userId: string, mark: PieceMark = {}): Promise<{ ok: true; entryIds: string[] } | Failure> {
  const entry = await ProjectSiteLog.findOne({ _id: id, type: "dispatch" }).lean();
  if (!entry) return { ok: false, status: 404, code: "NOT_FOUND", message: "Dispatch not found" };
  if (entry.deliveryStatus !== "requested")
    return { ok: false, status: 409, code: "ALREADY_DISPATCHED", message: "This has already been dispatched" };
  if (!Number.isFinite(quantity) || quantity <= 0)
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Enter a quantity to send" };

  const order = X.cmp(X.exact(quantity), X.exact(entry.quantity));
  if (order > 0) return { ok: false, status: 400, code: "VALIDATION_ERROR", message: `Only ${entry.quantity} is still pending` };
  if (order === 0) return markDispatchInTransit(id, userId, mark);

  // Check before splitting, so a request with no stock behind it is left as one line.
  if (!entry.reserved && !(await InventoryLog.exists({ material: entry.material, quantityToDispatch: { $gte: quantity } })))
    return { ok: false, status: 409, code: "INSUFFICIENT_STOCK", message: "Not enough stock to send this quantity" };

  const rate = entry.rateExact ?? String(entry.rate);
  const { taken, left } = splitPriceBands(
    entry.priceBands?.length ? entry.priceBands : splitPriceBands([], entry.quantity, rate).taken,
    quantity,
    rate
  );
  // Only stock already held has real price batches; the rest is priced when it is sent.
  const keepBands = (entry.priceBands?.length ?? 0) > 0;
  const shrunk = await ProjectSiteLog.updateOne(
    { _id: entry._id, deliveryStatus: "requested", quantity: entry.quantity },
    { $set: { ...bandsRow(left), priceBands: keepBands ? left : [] } }
  );
  if (shrunk.modifiedCount !== 1)
    return { ok: false, status: 409, code: "CONFLICT", message: "This request just changed; reload and try again" };

  const base = { ...entry } as Record<string, unknown>;
  for (const k of ["_id", "createdAt", "updatedAt", "__v"]) delete base[k];
  let part;
  try {
    part = await ProjectSiteLog.create({ ...base, ...bandsRow(taken), priceBands: keepBands ? taken : [] });
  } catch (err) {
    // Put the full quantity back so nothing goes missing from the request.
    const { quantity: q, rate: r, rateExact, value, valueExact, priceBands } = entry;
    await ProjectSiteLog.updateOne({ _id: entry._id }, { $set: { quantity: q, rate: r, rateExact, value, valueExact, priceBands } });
    throw err;
  }
  return markDispatchInTransit(part._id.toString(), userId, mark);
}
