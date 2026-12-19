/**
 * Full-cascade delete of Dream Home challans CH-0001…CH-0005 (user decision,
 * 2026-12-19: the customer will raise their own PO for these goods):
 *
 *   - the 5 Challan documents
 *   - the delivered site logs on each challan's dispatch day (goods received
 *     under them) and, via their price-band lot ids, any stock lots /
 *     inventory logs that exist only for those lots
 *   - those lots removed from the project's GRN parts (empty parts dropped,
 *     days re-derived; a GRN left with no parts is removed)
 *
 * Everything deleted is dumped in full to backups/ first. Audit logs and
 * planned project-material rows are kept. Dry-run by default. Write with:
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *     npx tsx src/scripts/delete-dream-home-challans.ts --apply --confirm=firesafe
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db, type Document } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";
const CHALLAN_NOS = ["CH-0001", "CH-0002", "CH-0003", "CH-0004", "CH-0005"];

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const r2 = (n: number) => Math.round(n * 100) / 100;

async function plan(db: Db) {
  const project = await db.collection("projects").findOne({ name: /dream home/i });
  if (!project) throw new Error("Dream Home project not found");
  const challans = await db.collection("challans").find({ challanNo: { $in: CHALLAN_NOS }, project: project._id }).toArray();
  const found = challans.map((c) => String(c.challanNo)).sort();
  if (found.length !== CHALLAN_NOS.length) throw new Error(`Refusing: expected all 5 challans for Dream Home, found ${found.join(",") || "none"}`);

  const logs: Document[] = [];
  for (const day of [...new Set(challans.map((c) => String(c.dispatchDate)))].sort()) {
    const from = new Date(`${day}T00:00:00.000Z`);
    const to = new Date(from.getTime() + 86_400_000);
    logs.push(...(await db.collection("projectsitelogs").find({ project: project._id, date: { $gte: from, $lt: to } }).toArray()));
  }
  const lotIds = [...new Set(logs.flatMap((l) => (l.priceBands ?? []).map((b: Document) => b.lot).filter(Boolean).map(String)))].map((id) => new ObjectId(id));
  const [stockLots, invLogs] = await Promise.all([
    lotIds.length ? db.collection("stocklots").find({ _id: { $in: lotIds } }).toArray() : [],
    db.collection("inventorylogs").find({ material: { $in: [...new Set(logs.map((l) => l.material).filter(Boolean))] } }).toArray(),
  ]);
  const grns = await db.collection("grns").find({ project: project._id }).toArray();
  const lotKeys = new Set(challans.map((c) => `challan:${String(c.challanNo)}`));
  const grnPlan = grns.map((g) => {
    const parts: string[][] = (g.parts ?? []).map((p: Document) => (p.lots ?? []) as string[]);
    const after = parts.map((lots) => lots.filter((k) => !lotKeys.has(k))).filter((lots) => lots.length);
    const touched = JSON.stringify(parts) !== JSON.stringify(after);
    return { grn: g, before: parts, after, touched };
  });
  return { project, challans, logs, stockLots, invLogs, grnPlan };
}

async function main() {
  const client = new MongoClient(TARGET_URI);
  await client.connect();
  const db = client.db(TARGET_DB);
  const p = await plan(db);
  const logValue = r2(p.logs.reduce((s, l) => s + (Number(l.value) || 0), 0));

  console.log(`Target ${TARGET_DB} · Dream Home ${String(p.project._id)}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);
  console.log(`  challans: ${p.challans.map((c) => `${String(c.challanNo)} (${String(c.dispatchDate)})`).join(", ")}`);
  console.log(`  site logs to delete: ${p.logs.length} (value ₹${logValue.toLocaleString("en-IN")})`);
  console.log(`  stock lots tied to their price bands: ${p.stockLots.length} · inventory logs for their materials: ${p.invLogs.length}`);
  for (const g of p.grnPlan.filter((x) => x.touched)) {
    console.log(`  GRN ${String(g.grn.grnNo)}: parts ${g.before.length} -> ${g.after.length} ${JSON.stringify(g.before)} -> ${JSON.stringify(g.after)}`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `delete-dream-home-challans-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ target: TARGET_DB, applied: APPLY, challans: p.challans, siteLogs: p.logs, stockLots: p.stockLots, inventoryLogs: p.invLogs, grns: p.grnPlan.map((g) => g.grn) }, null, 2));
  console.log(`Backup (full docs): ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing deleted.");
    await client.close();
    return;
  }

  console.log("\n── applying ──");
  const ch = await db.collection("challans").deleteMany({ _id: { $in: p.challans.map((c) => c._id) } });
  console.log(`  challans deleted: ${ch.deletedCount}`);
  const lg = await db.collection("projectsitelogs").deleteMany({ _id: { $in: p.logs.map((l) => l._id) } });
  console.log(`  site logs deleted: ${lg.deletedCount}`);
  if (p.stockLots.length) {
    const sl = await db.collection("stocklots").deleteMany({ _id: { $in: p.stockLots.map((x) => x._id) } });
    console.log(`  stock lots deleted: ${sl.deletedCount}`);
  }
  for (const g of p.grnPlan.filter((x) => x.touched)) {
    if (!g.after.length) {
      await db.collection("grns").deleteOne({ _id: g.grn._id });
      console.log(`  GRN ${String(g.grn.grnNo)} removed (no parts left)`);
      continue;
    }
    // Days covered = old days minus the deleted dispatch days, plus the day of
    // any remaining receipt-based lot (its receipt date), so nothing is lost.
    const logDays = [...new Set<string>(p.logs.map((l) => new Date(l.date as Date).toISOString().slice(0, 10)))];
    const days = new Set<string>((g.grn.days as string[]).filter((d: string) => !logDays.includes(d)));
    for (const k of g.after.flat()) {
      const dayLot = k.match(/^day:(\d{4}-\d{2}-\d{2})$/);
      const supplierLot = k.match(/^supplier:.*@(\d{4}-\d{2}-\d{2})$/);
      if (dayLot) days.add(dayLot[1]);
      else if (supplierLot) days.add(supplierLot[1]);
      else if (k.startsWith("receipt:")) {
        const rec = await db.collection("deliveryreceipts").findOne({ _id: new ObjectId(k.slice("receipt:".length)) });
        const d = rec?.receivedAt ?? rec?.createdAt;
        if (d) days.add(new Date(d as Date).toISOString().slice(0, 10));
      } else if (k.startsWith("challan:")) {
        const c = await db.collection("challans").findOne({ challanNo: k.slice("challan:".length) });
        if (c?.dispatchDate) days.add(String(c.dispatchDate));
      }
    }
    const partsAfterDays = [...days].sort();
    await db.collection("grns").updateOne(
      { _id: g.grn._id },
      { $set: { parts: g.after.map((lots) => ({ lots })), days: partsAfterDays } },
    );
    console.log(`  GRN ${String(g.grn.grnNo)} updated: ${g.after.length} parts, days ${partsAfterDays.join(",")}`);
  }

  /* verify: nothing references the deleted challans/logs any more */
  const challanIds = p.challans.map((c) => c._id);
  const leftover = {
    challans: await db.collection("challans").countDocuments({ _id: { $in: challanIds } }),
    siteLogs: await db.collection("projectsitelogs").countDocuments({ _id: { $in: p.logs.map((l) => l._id) } }),
    grnRefs: await db.collection("grns").countDocuments({ project: p.project._id, parts: { $elemMatch: { lots: { $in: [...CHALLAN_NOS.map((n) => `challan:${n}`)] } } } }),
  };
  console.log(`  verify (all should be 0): ${JSON.stringify(leftover)}`);
  console.log(`\nDone. Backup: ${file}`);
  await client.close();
}

main().catch((err) => {
  console.error(`DELETE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
