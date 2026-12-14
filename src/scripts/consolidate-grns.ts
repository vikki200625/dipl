/**
 * Consolidate each project's GRNs into ONE GRN per project.
 *
 * Historically every "generate GRN" run created a new GRN document
 * (sequence 1, 2, 3, …) covering the newly delivered days. The requirement
 * now is a single GRN per project whose `days` list keeps growing.
 *
 * For every project with more than one GRN: the lowest-sequence GRN survives
 * (keeping its grnNo), its days become the sorted union of all the project's
 * GRN days, audit-log recordIds pointing at the merged GRNs are remapped to
 * the survivor, and the other GRN documents are deleted. Quantities are read
 * live from site logs by day, so merging day lists loses nothing.
 *
 * Dry-run by default. Write with:
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *     npx tsx src/scripts/consolidate-grns.ts --apply --confirm=firesafe
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

async function main() {
  const client = new MongoClient(TARGET_URI);
  await client.connect();
  const db = client.db(TARGET_DB);
  const grns = db.collection("grns");

  const all = await grns.find({}).sort({ project: 1, sequence: 1, createdAt: 1 }).toArray();
  const byProject = new Map<string, typeof all>();
  for (const g of all) {
    const arr = byProject.get(String(g.project)) ?? [];
    arr.push(g);
    byProject.set(String(g.project), arr);
  }

  type Plan = {
    project: string;
    survivor: string;
    survivorGrnNo: string;
    merged: Array<{ _id: string; grnNo: string; sequence: number }>;
    daysBefore: number;
    daysAfter: number;
  };
  const plans: Plan[] = [];
  for (const [project, docs] of byProject) {
    if (docs.length < 2) continue;
    const survivor = docs[0];
    const merged = docs.slice(1);
    const days = [...new Set(docs.flatMap((d) => (d.days as string[]) ?? []))].sort();
    plans.push({
      project,
      survivor: String(survivor._id),
      survivorGrnNo: String(survivor.grnNo),
      merged: merged.map((d) => ({ _id: String(d._id), grnNo: String(d.grnNo), sequence: Number(d.sequence) })),
      daysBefore: docs.reduce((s, d) => s + ((d.days as string[])?.length ?? 0), 0),
      daysAfter: days.length,
    });
  }

  console.log(`Target ${TARGET_DB} — ${all.length} GRNs across ${byProject.size} projects`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}\n`);
  if (!plans.length) console.log("Nothing to consolidate — every project already has at most one GRN.");
  for (const p of plans) {
    console.log(
      `project ${p.project}: keep ${p.survivorGrnNo} (${p.survivor.slice(0, 8)}), merge ` +
        p.merged.map((m) => `${m.grnNo} (seq ${m.sequence})`).join(", ") +
        ` — days ${p.daysBefore} → ${p.daysAfter} unique`,
    );
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const report = { target: TARGET_DB, applied: APPLY, plans };
  const file = path.join(dir, `consolidate-grns-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));

  if (!APPLY) {
    console.log(`\nDry run — nothing written. Report: ${file}`);
    await client.close();
    return;
  }

  console.log("\n── applying ──");
  let auditRemapped = 0;
  for (const p of plans) {
    const days = [...new Set(all.filter((g) => String(g.project) === p.project).flatMap((d) => (d.days as string[]) ?? []))].sort();
    await grns.updateOne({ _id: new ObjectId(p.survivor) }, { $set: { days } });
    for (const m of p.merged) {
      const r = await db.collection("auditlogs").updateMany(
        { module: "grns", recordId: m._id },
        { $set: { recordId: p.survivor } },
      );
      auditRemapped += r.modifiedCount;
      await grns.deleteOne({ _id: new ObjectId(m._id) });
    }
    console.log(`  ${p.survivorGrnNo}: merged ${p.merged.length} GRN(s), ${days.length} days`);
  }
  console.log(`  audit recordIds remapped: ${auditRemapped}`);
  console.log(`\nDone. Report: ${file}`);
  await client.close();
}

main().catch((err) => {
  console.error(`CONSOLIDATE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
