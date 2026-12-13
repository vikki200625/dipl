/**
 * One-off migration: fill in the new `size` field on every line of every
 * existing PrimaryOrder, copied from the material it points at (lines
 * created after this change already carry it — see /api/primary-orders
 * POST). Without this, older purchase orders print with a blank Size column.
 *
 * Safe to re-run. Usage: npx tsx --env-file=.env.local src/scripts/migrate-backfill-po-size.ts
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { Material } from "../server/models/material";
import { PrimaryOrder } from "../server/models/primary-order";

const MONGODB_URI = requireEnv("MONGODB_URI");

async function main() {
  await mongoose.connect(MONGODB_URI);

  const materials = await Material.find({}).select("_id size").lean();
  const sizeByMaterial = new Map(materials.map((m) => [String(m._id), m.size ?? ""]));

  const orders = await PrimaryOrder.find({ "lines.size": { $exists: false } });
  let updated = 0;
  for (const order of orders) {
    let changed = false;
    for (const line of order.lines) {
      if (line.size === undefined) {
        line.size = sizeByMaterial.get(String(line.material)) ?? "";
        changed = true;
      }
    }
    if (changed) {
      await order.save();
      updated++;
    }
  }
  console.log(`PrimaryOrder: backfilled line sizes on ${updated} order(s)`);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
