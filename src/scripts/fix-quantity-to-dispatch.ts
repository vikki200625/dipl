/**
 * Recomputes InventoryLog.quantityToDispatch from the actual dispatch history,
 * for materials where it's currently wrong: bulk-imported stock (marked
 * `atlasImportedAt`) landed with quantityToDispatch left at 0 instead of
 * `quantity`, even when nothing has ever been dispatched out of it.
 *
 * Correct value = quantity - (every ProjectSiteLog "dispatch" entry that has
 * actually taken stock off this counter): entries reserved when raised, or
 * ones that have moved past "requested" (in_transit/delivered) — a
 * "requested", unreserved entry hasn't touched inventory yet.
 *
 * Dry run by default — prints what would change. Pass --apply to write it.
 *
 * Usage:
 *   npx tsx --env-file=.env.local src/scripts/fix-quantity-to-dispatch.ts            (preview)
 *   npx tsx --env-file=.env.local src/scripts/fix-quantity-to-dispatch.ts --apply    (write)
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { InventoryLog } from "../server/models/inventory-log";
import { ProjectSiteLog } from "../server/models/project-site-log";
import { Material } from "../server/models/material";

const MONGODB_URI = requireEnv("MONGODB_URI");

async function run() {
  const apply = process.argv.includes("--apply");
  await mongoose.connect(MONGODB_URI);

  const logs = await InventoryLog.find({}).lean();
  const dispatched = await ProjectSiteLog.aggregate<{ _id: mongoose.Types.ObjectId; total: number }>([
    { $match: { type: "dispatch", $or: [{ reserved: true }, { deliveryStatus: { $ne: "requested" } }] } },
    { $group: { _id: "$material", total: { $sum: "$quantity" } } },
  ]);
  const dispatchedMap = new Map(dispatched.map((d) => [String(d._id), d.total]));

  const changes: { materialId: string; productId: string; quantity: number; dispatched: number; from: number; to: number }[] = [];
  const skippedNegative: { materialId: string; productId: string; quantity: number; dispatched: number }[] = [];
  for (const log of logs) {
    const dispatchedQty = dispatchedMap.get(String(log.material)) ?? 0;
    // Dispatch history outweighing received quantity means something else is off about this
    // material's record — leave it untouched rather than guess by clamping to 0.
    if (log.quantity - dispatchedQty < 0) {
      skippedNegative.push({ materialId: String(log.material), productId: log.productId, quantity: log.quantity, dispatched: dispatchedQty });
      continue;
    }
    const correct = Math.round((log.quantity - dispatchedQty) * 100) / 100;
    if (correct !== log.quantityToDispatch) {
      changes.push({
        materialId: String(log.material),
        productId: log.productId,
        quantity: log.quantity,
        dispatched: dispatchedQty,
        from: log.quantityToDispatch,
        to: correct,
      });
    }
  }

  console.log(`InventoryLog rows: ${logs.length}`);
  console.log(`Rows whose quantityToDispatch is wrong: ${changes.length}`);
  const totalFromSum = changes.reduce((s, c) => s + c.from, 0);
  const totalToSum = changes.reduce((s, c) => s + c.to, 0);
  console.log(`Sum of quantityToDispatch across those rows: ${totalFromSum} -> ${totalToSum}`);

  console.log("\nFirst 20 changes:");
  for (const c of changes.slice(0, 20)) {
    console.log(`${c.productId.padEnd(10)} quantity=${c.quantity}  dispatched=${c.dispatched}  quantityToDispatch: ${c.from} -> ${c.to}`);
  }

  if (skippedNegative.length) {
    console.log(`\n${skippedNegative.length} material(s) skipped — recorded dispatch exceeds received quantity, left untouched:`);
    const mats = await Material.find({ _id: { $in: skippedNegative.map((s) => s.materialId) } }).select("productId name").lean();
    const nameMap = new Map(mats.map((m) => [String(m._id), m.name]));
    for (const s of skippedNegative)
      console.log(`  ${s.productId.padEnd(10)} ${nameMap.get(s.materialId) ?? ""}  quantity=${s.quantity}  dispatched=${s.dispatched}  (currently ${logs.find((l) => String(l.material) === s.materialId)?.quantityToDispatch})`);
  }

  if (!apply) {
    console.log("\nDry run only — rerun with --apply to write these changes.");
    await mongoose.disconnect();
    return;
  }

  let written = 0;
  for (const c of changes) {
    await InventoryLog.updateOne({ material: new mongoose.Types.ObjectId(c.materialId) }, { $set: { quantityToDispatch: c.to } });
    written++;
  }
  console.log(`\nWrote ${written} row(s).`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Fix failed:", err);
  process.exit(1);
});
