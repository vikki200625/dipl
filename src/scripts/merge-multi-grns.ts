/**
 * Merge a project's multiple GRN documents into its single GRN (lowest
 * sequence), each former GRN becoming one part inside it — the model is now
 * ONE physical GRN per project, divided into parts (1st GRN, 2nd GRN, …).
 * Per database (run once per DB via MONGODB_URI). Dry-run by default; full
 * GRN docs backed up to backups/ before writing.
 *   MONGODB_URI='…' npx tsx src/scripts/merge-multi-grns.ts --apply --confirm=merge-multi-grns
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { User } from "@/server/models/user";
import { grnPartsOf, listGrnLots } from "@/server/services/project-grn-excel";
import { createAuditLog } from "@/lib/audit";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
if (APPLY && CONFIRM !== "merge-multi-grns") throw new Error("Refusing to write: pass --confirm=merge-multi-grns");

async function main() {
  await connectDB();
  const dbName = mongoose.connection.db?.databaseName;
  const projects = await Grn.distinct("project") as mongoose.Types.ObjectId[];
  const multi = [];
  for (const pid of projects) {
    const grns = await Grn.find({ project: pid }).sort({ sequence: 1 }).lean<Array<{ _id: mongoose.Types.ObjectId; grnNo: string; sequence: number; days: string[]; lots?: string[]; parts?: Array<{ lots: string[] }> }>>();
    if (grns.length > 1) multi.push({ pid, grns });
  }
  console.log(`DB=${dbName}: ${multi.length} project(s) with multiple GRNs; mode=${APPLY ? "APPLY" : "DRY RUN"}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `merge-multi-grns-${dbName}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  const backup: Record<string, unknown> = { db: dbName, applied: APPLY, projects: {} };

  const admin = await User.findOne({ email: "admin@dipl.in" }).select("_id").lean<{ _id: mongoose.Types.ObjectId }>();

  for (const { pid, grns } of multi) {
    const allLots = await listGrnLots(String(pid));
    const lotByKey = new Map(allLots.map((l) => [l.key, l]));
    const parts: string[][] = [];
    for (const g of grns) parts.push(...grnPartsOf(g, allLots).filter((keys: string[]) => keys.length));
    const days = [...new Set(parts.flat().map((k) => lotByKey.get(k)!.day))].sort();
    const target = grns[0];
    console.log(` project=${String(pid)} GRNs=[${grns.map((g) => `${g.grnNo}(${g.parts?.length ?? (g.lots?.length ? "lots" : "days")})`).join(", ")}] -> single ${target.grnNo} with ${parts.length} parts (${parts.map((p) => p.length).join("+")} lots)`);
    (backup.projects as Record<string, unknown>)[String(pid)] = { before: grns, parts, days };

    if (!APPLY) continue;
    await Grn.findByIdAndUpdate(target._id, { $set: { parts: parts.map((lots) => ({ lots })), days }, $unset: { lots: "" } });
    await createAuditLog({
      userId: admin?._id?.toString() ?? "",
      action: "update",
      module: "grns",
      recordId: String(target._id),
      previousValue: { parts: grnPartsOf(target, allLots), days: target.days },
      newValue: { grnNo: target.grnNo, parts, days, note: `Merged ${grns.slice(1).map((g) => g.grnNo).join(", ")} into this GRN as parts` },
    });
    for (const extra of grns.slice(1)) {
      await Grn.deleteOne({ _id: extra._id });
      await createAuditLog({
        userId: admin?._id?.toString() ?? "",
        action: "delete",
        module: "grns",
        recordId: String(extra._id),
        previousValue: { grnNo: extra.grnNo, sequence: extra.sequence, parts: grnPartsOf(extra, allLots), days: extra.days },
        newValue: { note: "Merged into the project's single GRN as a part" },
      });
    }
  }

  writeFileSync(file, JSON.stringify(backup, null, 2));
  console.log(`Backup/report: ${file}`);
  if (!APPLY) console.log("\nDry run — nothing written.");
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`MERGE FAILED: ${(err as Error).message}`);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
