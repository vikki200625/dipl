/**
 * Renumber the live catalogue-merge CPVC inserts back to their local
 * productIds: live CPVC-139…275 → CPVC-001…137 (the seeded live
 * CPVC-001…137 duplicates were already deleted, so the numbers are free).
 *
 * The mapping is verified, not assumed: each live insert must content-match
 * (name|size|make|modelNo|unit) the local item numbered exactly 138 lower.
 * Denormalised productId strings (site logs, PO lines, inventory/stock lots,
 * shortages) are updated to match, and the material_code_CPVC counter is
 * reseeded to the live maximum so future inserts continue local numbering.
 * HW-037 is deliberately untouched: live HW-037 is a different item
 * (Flexible Hose Dropper) from local HW-037 (Hitech Clamp 3/4", live HW-044).
 *
 * Dry-run by default. Write with:
 *   SOURCE_URI='mongodb://127.0.0.1:27017' SOURCE_DB=dipl_local \
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *     npx tsx src/scripts/renumber-live-cpvc.ts --apply --confirm=firesafe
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
const OFFSET = 138;

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const contentKey = (d: Record<string, unknown>) =>
  [d.name, d.size, d.make, d.modelNo, d.unit].map(norm).join(" | ");
const cpvcNum = (pid: unknown) => {
  const m = /^CPVC-(\d+)$/.exec(String(pid ?? ""));
  return m ? Number(m[1]) : null;
};
const pidOf = (n: number) => `CPVC-${String(n).padStart(3, "0")}`;

async function main() {
  const srcClient = new MongoClient(SOURCE_URI);
  const dstClient = new MongoClient(TARGET_URI);
  await srcClient.connect();
  await dstClient.connect();
  const src = srcClient.db(SOURCE_DB);
  const dst = dstClient.db(TARGET_DB);

  const localByPid = new Map(
    (await src.collection("materials").find({ productId: /^CPVC-/ }).toArray()).map((d) => [String(d.productId), d]),
  );
  const liveCpvc = await dst.collection("materials").find({ productId: /^CPVC-/ }).toArray();
  const liveByPid = new Map(liveCpvc.map((d) => [String(d.productId), d]));

  type Row = { liveId: ObjectId; from: string; to: string };
  const rows: Row[] = [];
  for (const d of liveCpvc) {
    const n = cpvcNum(d.productId);
    if (n === null || n <= OFFSET) continue;
    const to = pidOf(n - OFFSET);
    const local = localByPid.get(to);
    if (!local) throw new Error(`No local counterpart ${to} for live ${d.productId} — refusing to renumber blind.`);
    if (contentKey(local as Record<string, unknown>) !== contentKey(d as Record<string, unknown>)) {
      throw new Error(`Content mismatch for ${d.productId} -> ${to}: live=${contentKey(d as Record<string, unknown>)} local=${contentKey(local as Record<string, unknown>)}`);
    }
    if (liveByPid.has(to)) throw new Error(`Target ${to} already exists on live — refusing.`);
    rows.push({ liveId: d._id as ObjectId, from: String(d.productId), to });
  }
  rows.sort((a, b) => a.from.localeCompare(b.from));
  console.log(`Target ${TARGET_DB} — Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);
  console.log(`Renumber candidates: ${rows.length} (live CPVC-139…275 → CPVC-001…137)`);
  for (const r of rows.slice(0, 5)) console.log(`  ${r.from} -> ${r.to}`);
  if (rows.length > 5) console.log(`  …`);
  if (!rows.length) throw new Error("No renumber candidates found — already aligned? Refusing to proceed.");

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const report = {
    target: TARGET_DB,
    source: SOURCE_DB,
    applied: APPLY,
    renumbered: rows.map((r) => ({ from: r.from, to: r.to })),
    stringsUpdated: {} as Record<string, number>,
  };
  const file = path.join(dir, `renumber-live-cpvc-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));

  if (!APPLY) {
    console.log(`\nDry run — nothing written. Report: ${file}`);
    await srcClient.close();
    await dstClient.close();
    return;
  }

  console.log("\n── applying ──");
  const mats = dst.collection("materials");
  // Phase 1: vacate source numbers into a temp namespace (unique index safe).
  for (const r of rows) await mats.updateOne({ _id: r.liveId }, { $set: { productId: `__REN__${r.from}` } });
  // Phase 2: land on final numbers.
  for (const r of rows) await mats.updateOne({ _id: r.liveId }, { $set: { productId: r.to } });
  console.log(`  materials renumbered: ${rows.length}`);

  const tally: Record<string, number> = {};
  for (const r of rows) {
    const byMat: Array<[string, Record<string, unknown>]> = [
      ["projectsitelogs", { material: r.liveId }],
      ["inventorylogs", { material: r.liveId }],
      ["stocklots", { material: r.liveId }],
      ["materialshortages", { material: r.liveId }],
    ];
    for (const [coll, filter] of byMat) {
      const res = await dst.collection(coll).updateMany(filter, { $set: { productId: r.to } });
      if (res.modifiedCount) tally[coll] = (tally[coll] ?? 0) + res.modifiedCount;
    }
    const pos = await dst.collection("primaryorders").find({ "lines.material": r.liveId }).toArray();
    for (const o of pos) {
      const res = await dst.collection("primaryorders").updateOne(
        { _id: o._id, "lines.material": r.liveId },
        { $set: { "lines.$.productId": r.to } },
      );
      if (res.modifiedCount) tally["primaryorders.lines"] = (tally["primaryorders.lines"] ?? 0) + 1;
    }
    const receipts = await dst.collection("deliveryreceipts").find({ "lines.material": r.liveId }).toArray();
    for (const rc of receipts) {
      const res = await dst.collection("deliveryreceipts").updateOne(
        { _id: rc._id, "lines.material": r.liveId },
        { $set: { "lines.$.productId": r.to } },
      );
      if (res.modifiedCount) tally["deliveryreceipts.lines"] = (tally["deliveryreceipts.lines"] ?? 0) + 1;
    }
  }
  console.log(`  productId strings updated: ${JSON.stringify(tally)}`);
  report.stringsUpdated = tally;

  // Reseed the CPVC code counter to the live maximum so the next insert
  // continues from local numbering instead of reviving a high offset.
  const maxNum = Math.max(
    0,
    ...(await dst.collection("materials").find({ productId: /^CPVC-/ }).toArray()).map((d) => cpvcNum(d.productId) ?? 0),
  );
  await dst.collection<{ _id: string; seq?: number }>("counters").updateOne({ _id: "material_code_CPVC" }, { $set: { seq: maxNum } }, { upsert: true });
  console.log(`  material_code_CPVC reseeded to ${maxNum}`);

  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nDone. Report: ${file}`);
  await srcClient.close();
  await dstClient.close();
}

main().catch((err) => {
  console.error(`RENUMBER FAILED: ${(err as Error).message}`);
  process.exit(1);
});
