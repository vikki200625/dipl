/**
 * One-off local-only migration: rename/reorganise the inventory categories.
 * Updates both `materials.sheet` (inventory tabs) and `materials.category`
 * (catalogue filter), plus the sheet snapshot stored on inventory logs.
 *
 * SUPERSEDED: this sheet-by-sheet map cannot tell pipes from fittings inside the
 * old "Pipe Fittings" sheet, and it does not split Control Panel out of Pump.
 * Use `merge-production-catalogue.ts` instead — it carries the final names and
 * the per-item rules, and is safe to re-run.
 *
 * Usage: npx tsx src/scripts/rename-inventory-categories.ts
 */
import { MongoClient } from "mongodb";

const uri = process.env.TARGET_URI ?? "mongodb://127.0.0.1:27017";
const dbName = process.env.TARGET_DB ?? "dipl_local";

if (uri.includes("mongodb+srv://") || !/127\.0\.0\.1|localhost/.test(uri)) {
  console.error(`Refusing to write to a non-local target: ${uri}`);
  process.exit(1);
}

/** Old inventory tab name → final category name used for both sheet and category. */
const RENAME: Record<string, string> = {
  "M.S Reducer & Elbow & Flange": "MS/GI Pipe Fitting/elbow/flange",
  "HARDWARE FITTING": "Hardware Fitting",
  "Fire Alarm Panel": "Fire Alarm Panel",
  "4 way": "Hydrant Valve and Sprinkler",
  VALVES: "Valves",
  "Extinguisher Fire": "Fire Extinguisher and Bucket",
  "Hose Reel & Box": "Hose Reel & Box",
  "Control Panel & Pump": "Pump",
  NewAge: "Hydrant Valve and Sprinkler",
  "PVC Material": "CPVC Material",
  PAINT: "Paint",
  CABLE: "Cable",
  // NOTE: this sheet also holds 8 forge elbows which belong to the fitting
  // category, not the pipe category — see the SUPERSEDED note above.
  "Pipe Fittings": "GI/MS Pipe",
};

/** New category records to add to the category master alongside the renames. */
const NEW_CATEGORIES = ["Control Panel", "Pump", "Sign Age", "Hydrant Valve and Sprinkler"];

const client = new MongoClient(uri);

async function main() {
  await client.connect();
  const db = client.db(dbName);
  const materials = db.collection("materials");
  const logs = db.collection("inventorylogs");
  const categories = db.collection("categories");

  const sheets = await materials.distinct("sheet");
  // A resumed run sees final names from the previous partial run — those are fine too.
  const known = new Set([...Object.keys(RENAME), ...Object.values(RENAME)]);
  const unmapped = sheets.filter((s) => !known.has(s));
  if (unmapped.length) throw new Error(`Unmapped material sheets: ${unmapped.join(", ")}`);

  console.log(`Materials: ${await materials.countDocuments()} · logs: ${await logs.countDocuments()}`);

  // The two merged categories contain the same 4-way body with different rates.
  // Keep both catalogue rows, so the name/spec index must stop being unique.
  const indexName = "name_1_size_1_make_1_modelNo_1_unit_1_category_1";
  const existing = (await materials.indexes()).find((i) => i.name === indexName);
  if (existing?.unique) {
    await materials.dropIndex(indexName);
    await materials.createIndex(existing.key, { name: indexName });
    console.log(`  removed uniqueness from ${indexName} (merged categories contain legitimate duplicates)`);
  }

  for (const [oldName, newName] of Object.entries(RENAME)) {
    const m = await materials.updateMany({ sheet: oldName }, { $set: { sheet: newName, category: newName } });
    const l = await logs.updateMany({ sheet: oldName }, { $set: { sheet: newName } });
    console.log(`  ${oldName.padEnd(30)} → ${newName.padEnd(30)} (${m.modifiedCount} materials, ${l.modifiedCount} logs)`);
  }

  const now = new Date();
  for (const name of NEW_CATEGORIES) {
    await categories.updateOne(
      { name },
      { $setOnInsert: { name, description: "", isDeleted: false, createdAt: now, updatedAt: now } },
      { upsert: true }
    );
  }
  console.log(`Categories master: ${NEW_CATEGORIES.join(", ")} (added if missing)`);

  console.log("Final material categories:", (await materials.distinct("category")).sort().join(" | "));
  console.log("Final material sheets:   ", (await materials.distinct("sheet")).sort().join(" | "));
  console.log("Migration complete.");
}

main()
  .catch((err: unknown) => {
    console.error("MIGRATION FAILED:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.close();
  });
