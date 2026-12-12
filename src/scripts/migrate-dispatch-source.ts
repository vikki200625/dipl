/**
 * One-off migration: backfill `source` on existing ProjectSiteLog dispatch
 * entries (and Challan docs) that predate the vendor/inventory split, then
 * sync the new { project, dispatchDate, source } unique index on Challan.
 *
 * Every pre-existing dispatch line with no `source` was dispatched straight
 * out of inventory (the vendor-receipt path has always set it), so it's
 * backfilled to "inventory". Challans are backfilled the same way, since a
 * challan with no `source` was generated before any journey split existed.
 *
 * Safe to re-run. Usage: npx tsx --env-file=.env.local src/scripts/migrate-dispatch-source.ts
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { ProjectSiteLog } from "../server/models/project-site-log";
import { Challan } from "../server/models/challan";

const MONGODB_URI = requireEnv("MONGODB_URI");

async function main() {
  await mongoose.connect(MONGODB_URI);

  const logsResult = await ProjectSiteLog.updateMany(
    { type: "dispatch", source: { $in: [null, undefined] } },
    { $set: { source: "inventory" } }
  );
  console.log(`ProjectSiteLog: backfilled source on ${logsResult.modifiedCount} dispatch entries`);

  const challansResult = await Challan.updateMany(
    { source: { $in: [null, undefined] } },
    { $set: { source: "inventory" } }
  );
  console.log(`Challan: backfilled source on ${challansResult.modifiedCount} challans`);

  // Replaces the old { project, dispatchDate } unique index with
  // { project, dispatchDate, source } as defined on the schema.
  await Challan.syncIndexes();
  console.log("Challan indexes synced");

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
