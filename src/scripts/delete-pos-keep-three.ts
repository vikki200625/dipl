/**
 * Delete every raised PrimaryOrder except the three Ajmera Investment Co. POs
 * the user chose to keep (DIPL - 256/257/258 of 26-27), together with the
 * delivery receipts and vendor invoices that belong to the deleted POs.
 *
 * Site logs stay (they are the stock-at-site record; their `referenceNo` text
 * trace of the PO number remains, and `deliveryReceipt` links to deleted
 * receipts are unset). Audit logs stay as history. Legacy `purchaseorders`
 * (the old Product-catalogue flow) are out of scope and untouched.
 *
 * Safety: refuses to run unless all three keeper POs exist; dry-run by
 * default. Write with:
 *   TARGET_URI='mongodb://127.0.0.1:27017' TARGET_DB=dipl_local \
 *     npx tsx src/scripts/delete-pos-keep-three.ts --apply --confirm=dipl_local
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";
const KEEP = ["DIPL - 256/26-27", "DIPL - 257/26-27", "DIPL - 258/26-27"];

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

async function main() {
  const client = new MongoClient(TARGET_URI);
  await client.connect();
  const db = client.db(TARGET_DB);
  const pos = db.collection("primaryorders");

  const keepers = await pos.find({ orderNo: { $in: KEEP } }).toArray();
  if (keepers.length !== KEEP.length) {
    throw new Error(
      `Expected all ${KEEP.length} keeper POs present, found ${keepers.length} (${keepers.map((k) => k.orderNo).join(", ")}). Refusing to delete anything.`,
    );
  }
  const del = await pos.find({ orderNo: { $nin: KEEP } }).toArray();
  const delIds = del.map((d) => d._id as ObjectId);
  const receipts = db.collection("deliveryreceipts");
  const invoices = db.collection("vendorinvoices");
  const delReceipts = await receipts.find({ primaryOrder: { $in: delIds } }).toArray();
  const delReceiptIds = delReceipts.map((r) => r._id as ObjectId);
  const delInvoices = await invoices.find({ primaryOrder: { $in: delIds } }).toArray();
  const siteLogsLinked = delReceiptIds.length
    ? await db.collection("projectsitelogs").countDocuments({ deliveryReceipt: { $in: delReceiptIds } })
    : 0;

  console.log(`Target ${TARGET_DB} — Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);
  console.log(`Keep: ${KEEP.map((k) => keepers.find((x) => x.orderNo === k)?.orderNo).join(", ")}`);
  console.log(`Delete POs (${del.length}): ${del.map((d) => d.orderNo).join(", ")}`);
  console.log(`Delete receipts: ${delReceipts.length} | invoices: ${delInvoices.length} | site-log receipt links to unset: ${siteLogsLinked}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const report = {
    target: TARGET_DB,
    applied: APPLY,
    kept: KEEP,
    deletedPos: del.map((d) => d.orderNo),
    deletedReceipts: delReceipts.map((r) => String(r._id)),
    deletedInvoices: delInvoices.map((v) => String(v._id)),
    siteLogLinksUnset: siteLogsLinked,
  };
  const file = path.join(dir, `delete-pos-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));

  if (!APPLY) {
    console.log(`\nDry run — nothing written. Report: ${file}`);
    await client.close();
    return;
  }

  console.log("\n── applying ──");
  const inv = await invoices.deleteMany({ primaryOrder: { $in: delIds } });
  console.log(`  invoices deleted: ${inv.deletedCount}`);
  const rec = await receipts.deleteMany({ primaryOrder: { $in: delIds } });
  console.log(`  receipts deleted: ${rec.deletedCount}`);
  let unset = 0;
  if (delReceiptIds.length) {
    const r = await db.collection("projectsitelogs").updateMany(
      { deliveryReceipt: { $in: delReceiptIds } },
      { $unset: { deliveryReceipt: "" } },
    );
    unset = r.modifiedCount;
    console.log(`  site-log deliveryReceipt links unset: ${unset}`);
  }
  const po = await pos.deleteMany({ orderNo: { $nin: KEEP } });
  console.log(`  POs deleted: ${po.deletedCount}`);
  report.siteLogLinksUnset = unset;
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nDone. Report: ${file}`);
  await client.close();
}

main().catch((err) => {
  console.error(`DELETE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
