/**
 * Delete the "Valves" material category (VLV-*) from ONE database:
 * price-batch stock lots -> inventory logs -> material documents.
 * The "Hydrant Valve and Sprinkler" category and the old Products catalogue
 * are NOT touched. Refuses to apply while any project/PO/invoice/receipt/
 * shortage/planned refs point at these materials (stock-side only cascade).
 * Full docs are backed up to backups/ before any write. Dry-run by default.
 *   TARGET_URI='mongodb://127.0.0.1:27017/dipl_local' TARGET_DB=dipl_local \
 *     npx tsx src/scripts/delete-valve-category.ts --apply --confirm=dipl_local
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "dipl_local";
const CATEGORY = "Valves";

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

async function main() {
  const client = new MongoClient(TARGET_URI);
  await client.connect();
  const db: Db = client.db(TARGET_DB);

  const mats = await db.collection("materials").find({ category: CATEGORY }).toArray();
  const ids = mats.map((m) => m._id as ObjectId);
  const [invLogs, lots, siteLogs, poLines, invLines, recLines, shortages, planned] = await Promise.all([
    ids.length ? db.collection("inventorylogs").find({ material: { $in: ids } }).toArray() : [],
    ids.length ? db.collection("stocklots").find({ material: { $in: ids } }).toArray() : [],
    ids.length ? db.collection("projectsitelogs").find({ material: { $in: ids } }).toArray() : [],
    ids.length ? db.collection("primaryorders").find({ "lines.material": { $in: ids } }).toArray() : [],
    ids.length ? db.collection("vendorinvoices").find({ "lines.product": { $in: ids } }).toArray() : [],
    ids.length ? db.collection("deliveryreceipts").find({ "lines.material": { $in: ids } }).toArray() : [],
    ids.length ? db.collection("materialshortages").find({ material: { $in: ids } }).toArray() : [],
    ids.length ? db.collection("projectmaterials").find({ product: { $in: ids } }).toArray() : [],
  ]);
  const stockQty = invLogs.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  const stockValue = Math.round(invLogs.reduce((s, l) => s + (Number(l.totalValue) || 0), 0) * 100) / 100;
  const blockers = {
    siteLogs: siteLogs.length,
    poLines: poLines.reduce((s, o) => s + ((o.lines ?? []) as Array<{ material?: unknown }>).filter((l) => ids.some((id) => String(id) === String(l.material))).length, 0),
    invoiceLines: invLines.reduce((s, v) => s + ((v.lines ?? []) as Array<{ product?: unknown }>).filter((l) => ids.some((id) => String(id) === String(l.product))).length, 0),
    receiptLines: recLines.reduce((s, r) => s + ((r.lines ?? []) as Array<{ material?: unknown }>).filter((l) => ids.some((id) => String(id) === String(l.material))).length, 0),
    shortages: shortages.length,
    planned: planned.length,
  };
  const blocked = Object.values(blockers).some((n) => n > 0);

  console.log(`Target ${TARGET_DB} · category "${CATEGORY}": ${mats.length} materials`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);
  console.log(`  stock: ${invLogs.length} inventory logs (qty ${stockQty}, value ₹${stockValue.toLocaleString("en-IN")}), ${lots.length} price lots`);
  console.log(`  live refs (must be 0 to apply): ${JSON.stringify(blockers)}`);
  console.log(`  sample: ${mats.slice(0, 8).map((m) => String(m.productId)).join(", ")}${mats.length > 8 ? ", …" : ""}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `delete-valves-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ target: TARGET_DB, applied: APPLY, category: CATEGORY, materials: mats, inventoryLogs: invLogs, stockLots: lots, blockers }, null, 2));
  console.log(`Backup (full docs): ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing deleted.");
    await client.close();
    return;
  }
  if (blocked) {
    console.log("\nBLOCKED: live references exist — nothing deleted. Resolve those first.");
    await client.close();
    return;
  }

  console.log("\n── applying ──");
  const sl = await db.collection("stocklots").deleteMany({ material: { $in: ids } });
  console.log(`  stock lots deleted: ${sl.deletedCount}`);
  const il = await db.collection("inventorylogs").deleteMany({ material: { $in: ids } });
  console.log(`  inventory logs deleted: ${il.deletedCount}`);
  const md = await db.collection("materials").deleteMany({ category: CATEGORY });
  console.log(`  materials deleted: ${md.deletedCount}`);

  const left = await db.collection("materials").countDocuments({ category: CATEGORY });
  console.log(`Done. "${CATEGORY}" materials remaining: ${left}. Backup: ${file}`);
  await client.close();
}

main().catch((err) => {
  console.error(`DELETE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
