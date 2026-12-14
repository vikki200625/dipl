/**
 * Delete live materials that have no content match in the local catalogue.
 *
 * Identity is by content (name|size|make|modelNo|unit, normalised) — NOT by
 * productId or _id: the catalogue merge renumbered colliding local items on
 * live (e.g. local CPVC-001 lives on as CPVC-139), and those must survive.
 * The live seeded CPVC-001…137 set (plain names like "Pipes(3Mtr)" vs the
 * local "CPVC Pipes(3Mtr)") has no content match and is deleted along with
 * the other seeded-only items.
 *
 * Safety: refuses to delete any candidate referenced by a PO line, site log,
 * stock lot, project-material row or shortage. Inventory logs belonging to
 * deleted materials are deleted with them (counts/values printed in dry-run).
 * Dry-run by default. Write with:
 *   SOURCE_URI='mongodb://127.0.0.1:27017' SOURCE_DB=dipl_local \
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *     npx tsx src/scripts/delete-live-extra-materials.ts --apply --confirm=firesafe
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const SOURCE_URI = process.env.SOURCE_URI ?? "mongodb://127.0.0.1:27017";
const SOURCE_DB = process.env.SOURCE_DB ?? "dipl_local";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const contentKey = (d: Record<string, unknown>) =>
  [d.name, d.size, d.make, d.modelNo, d.unit].map(norm).join(" | ");

async function main() {
  const srcClient = new MongoClient(SOURCE_URI);
  const dstClient = new MongoClient(TARGET_URI);
  await srcClient.connect();
  await dstClient.connect();
  const src = srcClient.db(SOURCE_DB);
  const dst = dstClient.db(TARGET_DB);

  const localMats = await src.collection("materials").find({}, { projection: { name: 1, size: 1, make: 1, modelNo: 1, unit: 1 } }).toArray();
  const localKeys = new Set(localMats.map((d) => contentKey(d as Record<string, unknown>)));
  const liveMats = await dst.collection("materials").find({}).toArray();
  const extras = liveMats.filter((d) => !localKeys.has(contentKey(d as Record<string, unknown>)));
  const extraIds = extras.map((d) => d._id as ObjectId);

  console.log(`Source ${SOURCE_DB}: ${localMats.length} materials | Target ${TARGET_DB}: ${liveMats.length}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);

  /* safety: no live references outside inventorylogs */
  const refChecks: Array<[string, Record<string, unknown>]> = [
    ["projectsitelogs.material", { material: { $in: extraIds } }],
    ["stocklots.material", { material: { $in: extraIds } }],
    ["projectmaterials.product", { product: { $in: extraIds } }],
    ["materialshortages.material", { material: { $in: extraIds } }],
  ];
  for (const [label, filter] of refChecks) {
    const coll = label.split(".")[0];
    const n = await dst.collection(coll).countDocuments(filter);
    if (n > 0) throw new Error(`Refusing: ${n} ${label} reference(s) point at extra materials.`);
  }
  const pos = await dst.collection("primaryorders").find({}).toArray();
  const poRefs = pos.flatMap((o) => (o.lines as Array<{ material: ObjectId }>).filter((l) => extraIds.some((id) => String(id) === String(l.material))));
  if (poRefs.length) throw new Error(`Refusing: ${poRefs.length} PO line(s) reference extra materials.`);

  const invLogs = await dst.collection("inventorylogs").find({ material: { $in: extraIds } }).toArray();
  const invQty = invLogs.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  const invQtd = invLogs.reduce((s, l) => s + (Number(l.quantityToDispatch) || 0), 0);
  const invValue = Math.round(invLogs.reduce((s, l) => s + (Number(l.totalValue) || 0), 0) * 100) / 100;
  console.log(`Extras to delete: ${extras.length} materials + ${invLogs.length} inventory logs (qty ${invQty}, dispatchable ${invQtd}, value ₹${invValue})`);
  for (const d of extras) console.log(`  ${d.productId} | ${d.name} | ${d.category}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const report = {
    target: TARGET_DB,
    source: SOURCE_DB,
    applied: APPLY,
    deletedProductIds: extras.map((d) => String(d.productId)),
    deletedInventoryLogs: invLogs.length,
    inventoryQty: invQty,
    inventoryDispatchable: invQtd,
    inventoryValue: invValue,
  };
  const file = path.join(dir, `delete-live-extra-materials-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));

  if (!APPLY) {
    console.log(`\nDry run — nothing written. Report: ${file}`);
    await srcClient.close();
    await dstClient.close();
    return;
  }

  console.log("\n── applying ──");
  const inv = await dst.collection("inventorylogs").deleteMany({ material: { $in: extraIds } });
  console.log(`  inventory logs deleted: ${inv.deletedCount}`);
  const mat = await dst.collection("materials").deleteMany({ _id: { $in: extraIds } });
  console.log(`  materials deleted: ${mat.deletedCount}`);
  console.log(`\nDone. Report: ${file}`);
  await srcClient.close();
  await dstClient.close();
}

main().catch((err) => {
  console.error(`DELETE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
