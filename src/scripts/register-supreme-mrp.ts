/**
 * Register items from the Supreme CPVC FlameGuard® MRP list (PDF extracted to JSON)
 * into the Material catalogue — inserting ONLY items that do not already exist.
 * Nothing already in the DB is modified. Safe to re-run.
 *
 * Pipes + fittings go into ONE category "CPVC FlameGuard" (code CPVC);
 * SKUs are auto-generated CPVC-NNN via the shared atomic allocator.
 *
 * Usage: npx tsx --env-file=.env.local src/scripts/register-supreme-mrp.ts <rows.json>
 */
import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { Material } from "../server/models/material";
import { InventoryLog } from "../server/models/inventory-log";
import { Category } from "../server/models/category";
import { allocateMaterialCode } from "../server/services/material-code";

const MONGODB_URI = requireEnv("MONGODB_URI");

interface Row {
  name: string;
  size: string;
  rate: number | null;
  kind: "pipe" | "fitting" | null;
  sr: number | null;
}

const MAKE = "Supreme";
const UNIT = "Nos";
const SHEET = "SUPREME FIRE MRP LIST";
const CATEGORY = "CPVC FlameGuard";
const CATEGORY_CODE = "CPVC";

async function run() {
  const file = process.argv[2] ?? "/tmp/opencode/supreme_rows.json";
  const rows = JSON.parse(readFileSync(file, "utf-8")) as Row[];

  await mongoose.connect(MONGODB_URI);
  await Material.syncIndexes();

  // ensure the single CPVC category exists with its code
  await Category.updateOne(
    { name: CATEGORY },
    { $setOnInsert: { name: CATEGORY, code: CATEGORY_CODE, isDeleted: false } },
    { upsert: true }
  );

  let inserted = 0;
  let skipped = 0;

  for (const r of rows) {
    const size = r.size || "";
    const name = r.name;

    // Dedup "if not exist then only": match by the unique compound key.
    const already = await Material.findOne({ name, size, make: MAKE, modelNo: "", unit: UNIT, category: CATEGORY }).lean();
    if (already) {
      skipped++;
      continue;
    }

    const productId = await allocateMaterialCode(CATEGORY);

    const created = await Material.create({
      productId,
      name,
      category: CATEGORY,
      make: MAKE,
      modelNo: "",
      unit: UNIT,
      size,
      specs: {},
      sheet: SHEET,
      srNo: r.sr ?? undefined,
      minStock: 0,
      isActive: true,
    });
    // Keep the ex-factory rate as the material's cost (app stores price on InventoryLog), no stock.
    if (r.rate != null && Number.isFinite(r.rate)) {
      await InventoryLog.create({
        material: created._id,
        productId,
        sheet: SHEET,
        quantity: 0,
        quantityToDispatch: 0,
        purchasePrice: r.rate,
        totalValue: 0,
        addedAt: new Date(),
      });
    }
    inserted++;
  }

  console.log(`Rows: ${rows.length}  inserted: ${inserted}  already-exists(skipped): ${skipped}`);
  console.log(`Total materials now: ${await Material.countDocuments()}`);
  console.log(`${CATEGORY_CODE}-* in "${CATEGORY}": ${await Material.countDocuments({ category: CATEGORY })}`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
