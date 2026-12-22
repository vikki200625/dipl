import { InventoryLog } from "@/server/models/inventory-log";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { consumeLots } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import { createAuditLog } from "@/lib/audit";

type Failure = { ok: false; status: number; code: string; message: string };

/**
 * Turns a "requested" material requirement into a real dispatch: takes the
 * quantity off the material's quantityToDispatch and moves it to "in_transit"
 * — the point at which it actually leaves the warehouse.
 */
export async function markDispatchInTransit(id: string, userId: string): Promise<{ ok: true; entryId: string } | Failure> {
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
    { $set: { deliveryStatus: "in_transit", source: entry.source ?? "inventory" } },
    { new: true }
  );
  if (!claimed)
    return { ok: false, status: 409, code: "ALREADY_DISPATCHED", message: "This has already been dispatched" };

  // A reserved requirement already came off quantityToDispatch when it was raised.
  const log = entry.reserved ? null : await InventoryLog.findOne({ material: entry.material });

  if (log) {
    const taken = await InventoryLog.updateOne(
      { _id: log._id, quantityToDispatch: { $gte: entry.quantity } },
      { $inc: { quantityToDispatch: -entry.quantity } }
    );
    if (taken.modifiedCount !== 1) {
      // Stock isn't there — revert the claim rather than leave an in_transit entry with
      // nothing decremented. Nothing irreversible has happened yet, so this is a clean abort.
      await ProjectSiteLog.updateOne({ _id: entry._id }, { $set: { deliveryStatus: "requested" } });
      return { ok: false, status: 409, code: "INSUFFICIENT_STOCK", message: "Stock changed before this could be dispatched; try again" };
    }
  }

  // Only now, after the claim and the stock decrement both succeeded, draw down price
  // lots — this is the one irreversible step, so it runs last and only once per entry.
  // Reserved requirements already had their lots consumed when raised.
  // FIFO, one row per price batch: the first batch stays on this entry and each further batch
  // becomes its own in-transit row with its exact rate. Nothing is averaged.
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
        await ProjectSiteLog.create({
          ...base,
          quantity: b.quantity,
          rate: b.rate,
          rateExact: b.rateExact,
          value: b.value,
          valueExact: b.valueExact,
          priceBands: [b],
        });
      }
    }
    await refreshStockValue(entry.material);
  }

  await createAuditLog({
    userId,
    action: "update",
    module: "project_site_logs",
    recordId: entry._id.toString(),
    newValue: { deliveryStatus: "in_transit" },
  });

  return { ok: true, entryId: entry._id.toString() };
}
