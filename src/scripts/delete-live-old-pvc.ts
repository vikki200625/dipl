/**
 * Hard-delete the OLD PVC catalogue from the live database: PVC-001…PVC-074
 * ("C PVC Fire Sprinkler Pipe (3 mtr)" etc. — the pre-merge duplicate set
 * that lives alongside the real CPVC-001… catalogue in category
 * "CPVC Material").
 *
 * Full cascade, chosen by the user on 2026-12-14: the materials plus every
 * dependent stocklot, inventory log, site log, shortage and project-material
 * row pointing at them are deleted. Audit logs are kept as history and the
 * material_code_PVC counter is left in place (no productId reuse).
 *
 * EXCEPTION (user decision, 2026-12-14): PVC-044 and PVC-074 — both
 * "CPVC Brass Elbow", the only Brass Elbow materials on live, referenced by
 * the kept POs DIPL-256/258 and PO-0260 — are KEPT. The other 72 go.
 *
 * Safety: refuses to run unless PVC-001…074 are all present and the delete
 * set is exactly those minus the two keeps, dumps the full documents of
 * everything it will delete to backups/ before writing, and in APPLY mode
 * refuses while any PrimaryOrder line still references a delete candidate.
 * Dry-run by default. Write with:
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *     npx tsx src/scripts/delete-live-old-pvc.ts --apply --confirm=firesafe
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const ALL_PVC = Array.from({ length: 74 }, (_, i) => `PVC-${String(i + 1).padStart(3, "0")}`);
const KEEP = ["PVC-044", "PVC-074"];

/** Dependent collections cascade-deleted with the materials: [collection, filter field]. */
const CASCADE: Array<[string, string]> = [
  ["inventorylogs", "material"],
  ["stocklots", "material"],
  ["projectsitelogs", "material"],
  ["materialshortages", "material"],
  ["projectmaterials", "product"],
];

async function main() {
  const client = new MongoClient(TARGET_URI);
  await client.connect();
  const db: Db = client.db(TARGET_DB);

  const allPvc = (await db.collection("materials").find({ productId: /^PVC-\d+$/ }).toArray())
    .sort((a, b) => String(a.productId).localeCompare(String(b.productId)));
  const allFound = allPvc.map((m) => String(m.productId));
  if (allFound.length !== ALL_PVC.length || allFound.some((p, i) => p !== ALL_PVC[i]))
    throw new Error(`Refusing: expected exactly PVC-001…074 present, found ${allFound.length} (${allFound[0] ?? "none"}…${allFound[allFound.length - 1] ?? "none"}).`);
  const mats = allPvc.filter((m) => !KEEP.includes(String(m.productId)));
  const found = mats.map((m) => String(m.productId));
  const ids = mats.map((m) => m._id as ObjectId);
  const idSet = new Set(ids.map((id) => String(id)));

  console.log(`Target ${TARGET_DB}: ${allFound.length} PVC materials present; deleting ${mats.length}, keeping ${KEEP.join(", ")}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);

  /* Blocker: any kept PrimaryOrder line still billing a PVC material. */
  const pos = await db.collection("primaryorders").find({}).toArray();
  const poRefs = pos.flatMap((o) =>
    ((o.lines as Array<Record<string, unknown>>) ?? [])
      .filter((l) => idSet.has(String(l.material)))
      .map((l) => ({ po: String(o._id), productId: String(l.productId ?? ""), quantity: l.quantity, rate: l.rate })),
  );
  console.log(`PrimaryOrder lines referencing PVC: ${poRefs.length}`);
  for (const r of poRefs) console.log(`  PO ${r.po} | ${r.productId} | qty ${String(r.quantity)} | rate ${String(r.rate)}`);

  const docs: Record<string, unknown[]> = { materials: mats };
  const counts: Record<string, number> = { materials: mats.length };
  for (const [coll, field] of CASCADE) {
    const rows = await db.collection(coll).find({ [field]: { $in: ids } }).toArray();
    docs[coll] = rows;
    counts[coll] = rows.length;
    const qty = rows.reduce((s, r) => s + (Number(r.quantity) || 0), 0);
    console.log(`  ${coll}: ${rows.length} rows to cascade-delete (qty ${qty})`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `delete-live-old-pvc72-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ target: TARGET_DB, applied: APPLY, productIds: found, keptProductIds: KEEP, counts, poRefs, docs }, null, 2));
  console.log(`Backup/report (full docs): ${file}`);

  if (poRefs.length > 0) {
    console.log(`\nBLOCKED: ${poRefs.length} PO line(s) still reference PVC materials — nothing deleted. Resolve those lines first, then re-run.`);
    await client.close();
    return;
  }
  if (!APPLY) {
    console.log(`\nDry run — nothing written. Re-run with --apply --confirm=${TARGET_DB} to hard-delete.`);
    await client.close();
    return;
  }

  console.log("\n── applying ──");
  for (const [coll, field] of CASCADE) {
    const res = await db.collection(coll).deleteMany({ [field]: { $in: ids } });
    console.log(`  ${coll} deleted: ${res.deletedCount}`);
  }
  const mat = await db.collection("materials").deleteMany({ _id: { $in: ids } });
  console.log(`  materials deleted: ${mat.deletedCount}`);

  const left = await db.collection("materials").countDocuments({ productId: /^PVC-\d+$/ });
  console.log(`\nDone. PVC materials remaining: ${left} (kept ${KEEP.join(", ")}). Report: ${file}`);
  await client.close();
}

main().catch((err) => {
  console.error(`DELETE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
