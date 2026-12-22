/**
 * Copy PF-129's INVENTORY picture from live into local dipl_local — and
 * nothing else (no POs, invoices, receipts or site logs are touched):
 * material fields, the inventory log (qty/available/value) and all 6
 * price-batch stock lots, remapped to the local PF-129 document.
 * Local docs being replaced are dumped to backups/ first. Dry-run default.
 *   SOURCE_URI='mongodb+srv://…/firesafe' LOCAL_URI='mongodb://127.0.0.1:27017' \
 *     npx tsx src/scripts/copy-pf129-from-live.ts --apply --confirm=copy-pf129-inventory
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Document } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const LIVE_URI = process.env.SOURCE_URI ?? "";
const LOCAL_URI = process.env.LOCAL_URI ?? "";
if (!LIVE_URI) throw new Error("SOURCE_URI is required (live)");
if (!LOCAL_URI) throw new Error("LOCAL_URI is required (local)");
if (APPLY && CONFIRM !== "copy-pf129-inventory") throw new Error("Refusing to write: pass --confirm=copy-pf129-inventory");

const PRODUCT_ID = "PF-129";

async function main() {
  const liveClient = new MongoClient(LIVE_URI);
  const localClient = new MongoClient(LOCAL_URI);
  await liveClient.connect();
  await localClient.connect();
  const live = liveClient.db("firesafe");
  const local = localClient.db("dipl_local");

  const liveMat = await live.collection("materials").findOne({ productId: PRODUCT_ID });
  if (!liveMat) throw new Error(`Live ${PRODUCT_ID} not found`);
  const localMat = await local.collection("materials").findOne({ productId: PRODUCT_ID });
  if (!localMat) throw new Error(`Local ${PRODUCT_ID} not found`);
  const liveMatId = liveMat._id as ObjectId;
  const localMatId = localMat._id as ObjectId;

  const liveInvLog = await live.collection("inventorylogs").findOne({ material: liveMatId });
  if (!liveInvLog) throw new Error(`Live inventory log for ${PRODUCT_ID} not found`);
  const liveLots = await live.collection("stocklots").find({ material: liveMatId }).sort({ receivedAt: 1 }).toArray();
  const localInvLogs = await local.collection("inventorylogs").find({ material: localMatId }).toArray();
  const localLotsBefore = await local.collection("stocklots").find({ material: localMatId }).toArray();

  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);
  console.log(` material: live ${String(liveMatId)} -> local ${String(localMatId)}`);
  console.log(` invlog: live qty=${liveInvLog.quantity} available=${liveInvLog.quantityToDispatch} value=₹${liveInvLog.totalValue} | local logs=${localInvLogs.length} (${localInvLogs.map((l) => `qty=${l.quantity}`).join(", ")})`);
  console.log(` lots: live ${liveLots.length} [${liveLots.map((l) => `qty=${l.quantity} left=${l.remaining}`).join("; ")}] | local ${localLotsBefore.length}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `copy-pf129-inventory-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ applied: APPLY, materialLocalBefore: localMat, invLogsBefore: localInvLogs, lotsBefore: localLotsBefore, liveInvLog, liveLots }, null, 2));
  console.log(`Backup: ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written.");
    await liveClient.close();
    await localClient.close();
    return;
  }

  console.log("\n── applying ──");
  // Material fields from live, keeping local _id/productId/createdAt.
  const liveFields: Document = { ...(liveMat as Document) };
  delete liveFields._id;
  delete liveFields.productId;
  delete liveFields.createdAt;
  await local.collection("materials").updateOne({ _id: localMatId }, { $set: { ...liveFields, updatedAt: new Date() } });
  console.log("  material fields updated from live");

  // Stock log + price-batch lots for this material only.
  await local.collection("inventorylogs").deleteMany({ material: localMatId });
  await local.collection("inventorylogs").insertOne({ ...liveInvLog, material: localMatId, _id: liveInvLog._id as ObjectId });
  await local.collection("stocklots").deleteMany({ material: localMatId });
  if (liveLots.length) {
    // A live lot _id may already exist locally under the duplicate MAT-series
    // material (same migration seed) — remint those locally; nothing local
    // references them (no PF-129 site logs locally, and none are copied).
    const existingLotIds = new Set((await local.collection("stocklots").find({}, { projection: { _id: 1 } }).toArray()).map((x) => String(x._id)));
    let reminted = 0;
    const prepared = liveLots.map((l) => {
      if (existingLotIds.has(String(l._id))) reminted++;
      return { ...l, material: localMatId, _id: existingLotIds.has(String(l._id)) ? new ObjectId() : l._id };
    });
    await local.collection("stocklots").insertMany(prepared);
    console.log(`  stock lots inserted (reminted ${reminted} colliding ids)`);
  }
  console.log(`  stock log + ${liveLots.length} lots replaced`);

  const log = await local.collection("inventorylogs").findOne({ material: localMatId });
  const lots = await local.collection("stocklots").find({ material: localMatId }).sort({ receivedAt: 1 }).toArray();
  console.log(`Done. Local ${PRODUCT_ID} now: qty=${log?.quantity} available=${log?.quantityToDispatch} value=₹${log?.totalValue}; lots=${lots.map((l) => `received=${l.quantity} left=${l.remaining}`).join("; ")}`);
  await liveClient.close();
  await localClient.close();
}

main().catch(async (err) => {
  console.error(`COPY FAILED: ${(err as Error).message}`);
  process.exit(1);
});
