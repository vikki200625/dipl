/**
 * One-off migration: create a zero-quantity InventoryLog for any active
 * Material that has none. Editing/deleting a material and the stock
 * quick-view are all keyed by the InventoryLog id, so a material with no
 * stock line (added at 0 qty / 0 rate, before materials/route.ts POST
 * always created one) is stuck — visible in the catalogue but unclickable.
 *
 * Safe to re-run. Usage: npx tsx --env-file=.env.local src/scripts/migrate-backfill-stock-lines.ts
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { Material } from "../server/models/material";
import { InventoryLog } from "../server/models/inventory-log";

const MONGODB_URI = requireEnv("MONGODB_URI");

async function main() {
  await mongoose.connect(MONGODB_URI);

  const materials = await Material.find({ isActive: true }).select("_id productId sheet").lean();
  const logs = await InventoryLog.find({}).select("material").lean();
  const withLog = new Set(logs.map((l) => String(l.material)));
  const orphans = materials.filter((m) => !withLog.has(String(m._id)));

  if (orphans.length > 0) {
    await InventoryLog.insertMany(
      orphans.map((m) => ({
        material: m._id,
        productId: m.productId,
        sheet: m.sheet,
        quantity: 0,
        quantityToDispatch: 0,
        purchasePrice: 0,
        totalValue: 0,
        addedAt: new Date(),
      }))
    );
  }
  console.log(`InventoryLog: backfilled a zero-stock line for ${orphans.length} material(s) that had none`);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
