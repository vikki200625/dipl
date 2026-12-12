/**
 * One-off migration:
 *   1. Merge my Supreme CPVC FlameGuard items (productId SFG-*) into ONE category
 *      "CPVC FlameGuard" (code CPVC) and re-key them to CPVC-001..NNN.
 *   2. Backfill `code` on every Category doc + create Category docs for material
 *      categories that don't have one, using codes derived from existing SKUs.
 *   3. Seed atomic per-category material-code counters from highest existing number.
 *
 * Safe to re-run. Usage: npx tsx --env-file=.env.local src/scripts/migrate-category-codes.ts
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { Category } from "../server/models/category";
import { Material } from "../server/models/material";
import { InventoryLog } from "../server/models/inventory-log";
import { reseedMaterialCounter } from "../server/services/material-code";

const MONGODB_URI = requireEnv("MONGODB_URI");

const CPVC_CAT = "CPVC FlameGuard";
const CPVC_CODE = "CPVC";
const pad = (n: number) => String(n).padStart(3, "0");

// code mapping for known categories (everything else is derived + flagged)
const KNOWN: Record<string, string> = {
  // material categories (real SKU prefixes already in use)
  "Pipe Fittings": "PF",
  Valves: "VLV",
  "PVC Material": "PVC",
  "Control Panel & Pump": "CPP",
  "Fire Alarm Panel": "FAP",
  "Hardware & Supports": "HW",
  Extinguisher: "EXT",
  Paint: "PNT",
  "Hose Reel & Box": "HRB",
  NewAge: "NA",
  Cable: "CBL",
  "4 Way & Hydrant": "HYD",
  QA: "QA",
  [CPVC_CAT]: CPVC_CODE,
  // legacy categories collection (not used by materials, still need a unique code)
  Consumables: "CONS",
  "Emergency Lighting": "EML",
  "Fire Alarm System": "FAS",
  "Fire Extinguishers": "FEXT",
  "Fire Hydrant System": "FHS",
  "Fire Pump System": "FPS",
  "Pipes & Fittings": "PNF",
  "Sprinkler System": "SPK",
};

const usedCodes = new Set<string>();
function allocCode(name: string): string {
  if (KNOWN[name]) return KNOWN[name].toUpperCase();
  // derive: uppercase letters/digits from name, first 4, ensure unique
  let base = name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) || "CAT";
  if (base.length < 2) base = (base + "XX").slice(0, 4);
  let code = base;
  let i = 1;
  while (usedCodes.has(code)) code = `${base.slice(0, 4)}${i++}`.slice(0, 6);
  return code;
}

async function run() {
  await mongoose.connect(MONGODB_URI);

  // ---- 1. merge my Supreme CPVC items into one category, re-key to CPVC-NNN ----
  const sfg = await Material.find({ productId: { $regex: /^SFG-/ } }).sort({ productId: 1 }).lean();
  let cpvcSeq = 0;
  for (const m of sfg) {
    cpvcSeq++;
    const newId = `${CPVC_CODE}-${pad(cpvcSeq)}`;
    const oldId = m.productId;
    await Material.updateOne(
      { _id: m._id },
      { $set: { productId: newId, category: CPVC_CAT, sheet: m.sheet || "SUPREME FIRE MRP LIST" } }
    );
    await InventoryLog.updateMany({ material: m._id }, { $set: { productId: newId } });
    await InventoryLog.updateMany({ productId: oldId }, { $set: { productId: newId } });
  }
  // clean up empty old split categories docs if any, and reset sequence
  await Category.deleteMany({ name: { $in: ["CPVC FlameGuard Pipes", "CPVC FlameGuard Fittings"] } });
  console.log(`CPVC merged: ${sfg.length} items re-keyed CPVC-001..${pad(cpvcSeq)}`);

  // ---- 2. backfill codes on Category docs + create docs for material categories ----
  // seed used codes from existing Category docs
  for (const c of await Category.find({}).lean()) {
    const code = (c.code || "").toUpperCase();
    if (code) usedCodes.add(code);
  }
  for (const v of Object.values(KNOWN)) usedCodes.add(v.toUpperCase());

  const names = new Set<string>();
  // names already in Category collection
  for (const c of await Category.find({}).lean()) names.add(c.name);
  // names used by materials
  const matCats = await Material.distinct("category");
  for (const n of matCats) if (n && String(n).trim()) names.add(String(n));

  const created: string[] = [];
  const updated: string[] = [];
  for (const name of names) {
    const existing = await Category.findOne({ name }).lean();
    if (existing) {
      if (!existing.code) {
        const code = allocCode(name);
        usedCodes.add(code);
        await Category.updateOne({ _id: existing._id }, { $set: { code } });
        updated.push(`${name}→${code}`);
      }
    } else {
      const code = allocCode(name);
      usedCodes.add(code);
      await Category.create({ name, code, isDeleted: false });
      created.push(`${name}→${code}`);
    }
  }
  // ensure merged CPVC doc has correct code
  await Category.updateOne({ name: CPVC_CAT }, { $set: { code: CPVC_CODE }, $setOnInsert: { name: CPVC_CAT } }, { upsert: true });

  console.log("categories created:", created.length, created);
  console.log("categories code-filled:", updated.length, updated);

  // ---- 3. seed atomic counters per code ----
  const all = await Category.find({}).lean();
  for (const c of all) if (c.code) await reseedMaterialCounter(c.code);

  await Category.syncIndexes();
  await Material.syncIndexes();

  console.log("categories total", await Category.countDocuments({}));
  console.log("materials total", await Material.countDocuments({}));
  await mongoose.disconnect();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
