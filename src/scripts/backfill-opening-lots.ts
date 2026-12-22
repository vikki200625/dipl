import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import * as X from "../lib/exact-money";
import { InventoryLog } from "../server/models/inventory-log";
import { StockLot } from "../server/models/stock-lot";
import { consumeLots, receiveLot } from "../server/services/stock-lots";
import { refreshStockValue, stockValueOf } from "../server/services/stock-value";

/**
 * One-time migration: give existing stock its first price lot.
 *
 * For every inventory item, available stock (quantityToDispatch) that is not
 * already covered by a lot gets ONE "Opening stock" lot at the item's stored
 * price, so FIFO and the lot-based stock value work from day one.
 *
 *   DRY RUN by default — it only prints what it would do and writes nothing.
 *   Pass --apply to write. Safe to run twice: it only fills the uncovered gap.
 *
 * The price used is the stored latest price (purchasePriceExact, else
 * purchasePrice). Nothing is averaged or rounded. Items with no price are
 * listed and skipped so nobody gets stock valued at zero by accident.
 */
async function run() {
  const apply = process.argv.includes("--apply");
  await mongoose.connect(requireEnv("MONGODB_URI"));
  const host = mongoose.connection.host;
  console.log(`${apply ? "APPLY" : "DRY RUN (nothing will be written)"} — database host: ${host}, db: ${mongoose.connection.name}\n`);

  const logs = await InventoryLog.find({}).lean();
  let toCreate = 0;
  let skippedNoPrice = 0;
  let covered = 0;
  let valueBefore = X.exact(0);

  for (const log of logs) {
    const available = log.quantityToDispatch ?? 0;
    const lots = await StockLot.find({ material: log.material, remaining: { $gt: 0 } }).lean();
    const inLots = lots.reduce((s, l) => X.add(s, X.exact(l.remaining)), X.exact(0));
    const gap = X.sub(X.exact(available), inLots);
    // An exact price is used as stored. A numeric-only price may carry floating-point noise from older
    // calculations (827.9999999999999 for 828), so it is trimmed to 12 significant digits: that removes the
    // noise and nothing a real price would ever need.
    const price = log.purchasePriceExact ?? (log.purchasePrice ? String(Number(Number(log.purchasePrice).toPrecision(12))) : "");

    valueBefore = X.add(valueBefore, X.mul(X.exact(available), X.exact(price || 0)));

    // Lots that hold more than is actually available (stock left before lots were drawn down) would
    // overstate the value, so the excess is taken off the oldest lots first, as FIFO would have.
    if (X.cmp(gap, X.exact(0)) < 0) {
      const excess = X.sub(X.exact(0), gap);
      console.log(`TRIM             ${log.productId}  lots hold ${X.toText(inLots)}, only ${available} available — remove ${X.toText(excess)} (oldest first)`);
      if (apply) {
        await consumeLots(log.material, X.toNumber(excess), "0");
        await refreshStockValue(log.material);
      }
      covered++;
      continue;
    }
    if (X.isZero(gap)) {
      covered++;
      continue;
    }
    if (!price || X.isZero(X.exact(price))) {
      skippedNoPrice++;
      console.log(`SKIP (no price)  ${log.productId}  available ${available}`);
      continue;
    }
    toCreate++;
    console.log(`LOT              ${log.productId}  ${X.toText(gap)} @ ₹${price}`);
    if (apply) {
      await receiveLot({
        material: log.material,
        productId: log.productId,
        quantity: X.toNumber(gap),
        rate: price,
        referenceNo: "Opening stock (migration)",
        receivedAt: log.addedAt ?? new Date(),
      });
      if (!log.purchasePriceExact) await InventoryLog.updateOne({ _id: log._id }, { $set: { purchasePriceExact: price } });
      await refreshStockValue(log.material);
    }
  }

  console.log(`\nItems: ${logs.length}  already covered: ${covered}  lots to create: ${toCreate}  skipped (no price): ${skippedNoPrice}`);
  console.log(`Stock value now (quantity × latest price): ₹${X.toText(valueBefore)}`);
  if (apply) {
    let after = X.exact(0);
    for (const log of await InventoryLog.find({}).lean()) {
      after = X.add(after, await stockValueOf(log.material, log.quantityToDispatch ?? 0, log.purchasePriceExact ?? log.purchasePrice ?? 0));
    }
    console.log(`Stock value after (lot-based): ₹${X.toText(after)}`);
  } else {
    console.log("Re-run with --apply to write these lots.");
  }
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
