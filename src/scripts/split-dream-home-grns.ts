/**
 * Dream Home GRN split (one database per run, via MONGODB_URI):
 * GRN-1 gets every challan lot delivered on or before 2026-10-31;
 * GRN-2 gets the rest (Nov 2026 onwards). Run twice — live (firesafe) and
 * local (dipl_local) — with the project's _id for that database.
 *
 * Idempotent-ish: re-running re-derives the same assignment. The existing
 * GRN-1 doc keeps its grnNo/sequence; GRN-2 reuses the existing second GRN
 * if there is one, otherwise a new GRN is created at the next sequence.
 * Dry-run by default; full GRN docs backed up to backups/ before writing.
 *   MONGODB_URI='…' PROJECT_ID=<dream-home-id> \
 *     npx tsx src/scripts/split-dream-home-grns.ts --apply --confirm=split-dream-home-grns
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { User } from "@/server/models/user";
import { listGrnLots } from "@/server/services/project-grn-excel";
import { nextGrnNo } from "@/server/services/order-no";
import { createAuditLog } from "@/lib/audit";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const PROJECT_ID = process.env.PROJECT_ID ?? "";
const CUTOFF = "2026-10-31";

if (!PROJECT_ID) throw new Error("PROJECT_ID is required (Dream Home _id in this database)");
if (APPLY && CONFIRM !== "split-dream-home-grns") throw new Error("Refusing to write: pass --confirm=split-dream-home-grns");

async function main() {
  await connectDB();
  const dbName = mongoose.connection.db?.databaseName;
  const lots = await listGrnLots(PROJECT_ID);
  const grns = await Grn.find({ project: PROJECT_ID }).sort({ sequence: 1 }).lean<{ _id: mongoose.Types.ObjectId; grnNo: string; sequence: number; days: string[]; lots?: string[] }[]>();
  if (!grns.length) throw new Error("No GRNs found for this project — nothing to split");

  const early = lots.filter((l) => l.day <= CUTOFF);
  const late = lots.filter((l) => l.day > CUTOFF);
  if (!early.length || !late.length) throw new Error(`Both sides must be non-empty (early=${early.length}, late=${late.length}) — refusing.`);

  const grn1 = grns[0];
  const grn2 = grns[1] ?? null;
  const currentOf = (key: string): string => {
    for (const g of grns) {
      const keys = g.lots?.length ? g.lots : lots.filter((l) => (g.days as string[]).includes(l.day)).map((l) => l.key);
      if (keys.includes(key)) return g.grnNo;
    }
    return "(none)";
  };

  console.log(`DB=${dbName} project=${PROJECT_ID}: ${lots.length} lots`);
  console.log(` GRN-1 (${grn1.grnNo}): <= ${CUTOFF} -> ${early.length} lots`);
  early.forEach((l) => console.log(`   ${l.day} | ${l.challanNo ?? "—"} | qty ${l.quantity} | now on ${currentOf(l.key)}`));
  console.log(` GRN-2 (${grn2 ? grn2.grnNo : "to create"}): > ${CUTOFF} -> ${late.length} lots`);
  late.forEach((l) => console.log(`   ${l.day} | ${l.challanNo ?? "—"} | qty ${l.quantity} | now on ${currentOf(l.key)}`));
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `split-dream-home-grns-${dbName}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ db: dbName, applied: APPLY, cutoff: CUTOFF, before: grns, early: early.map((l) => l.key), late: late.map((l) => l.key) }, null, 2));
  console.log(`Backup/report: ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written.");
    await mongoose.disconnect();
    return;
  }

  const admin = await User.findOne({ email: "admin@dipl.in" }).select("_id").lean<{ _id: mongoose.Types.ObjectId }>();
  const daysOf = (ls: typeof early) => [...new Set(ls.map((l) => l.day))].sort();

  const before1 = { lots: grn1.lots ?? null, days: grn1.days };
  await Grn.findByIdAndUpdate(grn1._id, { $set: { lots: early.map((l) => l.key), days: daysOf(early) } });
  await createAuditLog({
    userId: admin?._id?.toString() ?? "",
    action: "update",
    module: "grns",
    recordId: String(grn1._id),
    previousValue: before1,
    newValue: { grnNo: grn1.grnNo, lots: early.map((l) => l.key), days: daysOf(early), note: "Dream Home split: GRN-1 = deliveries on/before 2026-10-31" },
  });
  console.log(`  ${grn1.grnNo} updated: ${early.length} lots`);

  if (grn2) {
    const before2 = { lots: grn2.lots ?? null, days: grn2.days };
    await Grn.findByIdAndUpdate(grn2._id, { $set: { lots: late.map((l) => l.key), days: daysOf(late) } });
    await createAuditLog({
      userId: admin?._id?.toString() ?? "",
      action: "update",
      module: "grns",
      recordId: String(grn2._id),
      previousValue: before2,
      newValue: { grnNo: grn2.grnNo, lots: late.map((l) => l.key), days: daysOf(late), note: "Dream Home split: GRN-2 = deliveries after 2026-10-31" },
    });
    console.log(`  ${grn2.grnNo} updated: ${late.length} lots`);
  } else {
    const sequence = grns.reduce((m, g) => Math.max(m, g.sequence), 0) + 1;
    const grnNo = await nextGrnNo();
    const doc = await Grn.create({ grnNo, project: PROJECT_ID, sequence, days: daysOf(late), lots: late.map((l) => l.key), createdBy: admin?._id });
    await createAuditLog({
      userId: admin?._id?.toString() ?? "",
      action: "create",
      module: "grns",
      recordId: String(doc._id),
      newValue: { grnNo, project: PROJECT_ID, sequence, lots: late.map((l) => l.key), days: daysOf(late), note: "Dream Home split: GRN-2 = deliveries after 2026-10-31" },
    });
    console.log(`  ${grnNo} created (GRN-${sequence}): ${late.length} lots`);
  }

  console.log("Done.");
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`SPLIT FAILED: ${(err as Error).message}`);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
