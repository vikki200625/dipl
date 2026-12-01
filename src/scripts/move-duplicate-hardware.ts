/**
 * One-off local-only migration: move hardware items that were imported into
 * "MS/GI Pipe Fitting" into "Hardware Fitting", where the same descriptions
 * already live as HW-xxx catalogue rows.
 *
 * Usage: npx tsx src/scripts/move-duplicate-hardware.ts
 */
import { MongoClient } from "mongodb";

const uri = process.env.TARGET_URI ?? "mongodb://127.0.0.1:27017";
const dbName = process.env.TARGET_DB ?? "dipl_local";
if (uri.includes("mongodb+srv://") || !/127\.0\.0\.1|localhost/.test(uri)) {
  console.error(`Refusing to write to a non-local target: ${uri}`);
  process.exit(1);
}

const client = new MongoClient(uri);

async function main() {
  await client.connect();
  const db = client.db(dbName);
  const materials = db.collection("materials");
  const logs = db.collection("inventorylogs");

  const key = (name: unknown) => String(name ?? "").trim().toLowerCase();
  const hardwareNames = new Set(
    (await materials.find({ category: "Hardware Fitting" }).toArray()).map((d) => key(d.name))
  );

  const toMove = (await materials.find({ category: "MS/GI Pipe Fitting" }).toArray()).filter((d) =>
    hardwareNames.has(key(d.name))
  );
  if (!toMove.length) {
    console.log("Nothing to move.");
    return;
  }

  console.log(`Moving ${toMove.length} hardware items from MS/GI Pipe Fitting to Hardware Fitting:`);
  for (const d of toMove) console.log(`  ${d.productId} | ${d.name}`);

  const ids = toMove.map((d) => d._id);
  await materials.updateMany(
    { _id: { $in: ids } },
    { $set: { category: "Hardware Fitting", sheet: "Hardware Fitting" } }
  );
  const logResult = await logs.updateMany(
    { material: { $in: ids } },
    { $set: { sheet: "Hardware Fitting" } }
  );

  console.log(`Updated ${toMove.length} materials and ${logResult.modifiedCount} inventory logs.`);
  console.log(
    `MS/GI Pipe Fitting: ${await materials.countDocuments({ category: "MS/GI Pipe Fitting" })} · ` +
      `Hardware Fitting: ${await materials.countDocuments({ category: "Hardware Fitting" })}`
  );
}

main()
  .catch((err: unknown) => {
    console.error("MIGRATION FAILED:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.close();
  });
