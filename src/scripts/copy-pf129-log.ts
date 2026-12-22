/**
 * Copy PF-129's log(s) from live into local dipl_local: its project site logs
 * (the in-transit dispatch to Silver Sapphire shown in Recent movements).
 * Live has zero stock-transaction rows for PF-129, so site logs are the log.
 * Material refs remap live->local PF-129; project ids are shared; price-band
 * lot ids were preserved by copy-pf129-from-live so they still resolve.
 * Dry-run by default; backup report written either way.
 *   SOURCE_URI='mongodb+srv://…/firesafe' LOCAL_URI='mongodb://127.0.0.1:27017' \
 *     npx tsx src/scripts/copy-pf129-log.ts --apply --confirm=copy-pf129-log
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
if (APPLY && CONFIRM !== "copy-pf129-log") throw new Error("Refusing to write: pass --confirm=copy-pf129-log");

async function main() {
  const liveClient = new MongoClient(LIVE_URI);
  const localClient = new MongoClient(LOCAL_URI);
  await liveClient.connect();
  await localClient.connect();
  const live = liveClient.db("firesafe");
  const local = localClient.db("dipl_local");

  const liveMat = await live.collection("materials").findOne({ productId: "PF-129" });
  const localMat = await local.collection("materials").findOne({ productId: "PF-129" });
  if (!liveMat || !localMat) throw new Error("PF-129 must exist on both sides");
  const liveMatId = liveMat._id as ObjectId;
  const localMatId = localMat._id as ObjectId;

  const liveLogs = await live.collection("projectsitelogs").find({ material: liveMatId }).sort({ date: 1 }).toArray();
  const localUsersByEmail = new Map<string, ObjectId>();
  for (const u of await local.collection("users").find({}).toArray()) if (u.email) localUsersByEmail.set(String(u.email).toLowerCase(), u._id as ObjectId);
  const localVendorByName = new Map((await local.collection("vendors").find({}).toArray()).map((v) => [String(v.vendorName), v._id as ObjectId]));

  const toInsert: Document[] = [];
  for (const l of liveLogs) {
    if (await local.collection("projectsitelogs").findOne({ _id: l._id }, { projection: { _id: 1 } })) continue;
    const out: Document = { ...l, material: localMatId };
    if (out.createdBy) {
      const lu = await live.collection("users").findOne({ _id: out.createdBy as ObjectId });
      out.createdBy = lu?.email ? localUsersByEmail.get(String(lu.email).toLowerCase()) ?? null : null;
    }
    if (out.vendor) {
      const lv = await live.collection("vendors").findOne({ _id: out.vendor as ObjectId });
      out.vendor = lv ? localVendorByName.get(String(lv.vendorName)) ?? null : null;
    }
    if (out.deliveryReceipt) out.deliveryReceipt = null; // receipts are not copied (inventory/log scope only)
    toInsert.push(out);
  }

  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);
  console.log(` live PF-129 site logs: ${liveLogs.length} | to insert locally: ${toInsert.length}`);
  for (const l of toInsert) console.log(`  ${l.type} qty=${l.quantity} status=${l.deliveryStatus} date=${new Date(l.date as string).toISOString()} proj=${String(l.project)}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `copy-pf129-log-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ applied: APPLY, liveLogs, toInsert }, null, 2));
  console.log(`Backup/report: ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written.");
    await liveClient.close();
    await localClient.close();
    return;
  }

  if (toInsert.length) await local.collection("projectsitelogs").insertMany(toInsert);
  const now = await local.collection("projectsitelogs").find({ material: localMatId }).sort({ date: 1 }).toArray();
  console.log(`Done. Local PF-129 logs now: ${now.length} (${now.map((l) => `${String(l.type)}/${l.deliveryStatus} qty=${l.quantity}`).join("; ")})`);
  await liveClient.close();
  await localClient.close();
}

main().catch(async (err) => {
  console.error(`COPY FAILED: ${(err as Error).message}`);
  process.exit(1);
});
