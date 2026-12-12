/**
 * One-off migration: backfill `countedUnit`/`countedUnitSize` on the existing
 * GI pipe SKUs (stocked by the Mtr, counted at site in Nos — 6m per piece),
 * now that this is a material-level field instead of a hardcoded name check.
 *
 * Not required for display to keep working — lib/format.ts still falls back
 * to the old name-based check for any material with no `countedUnit` set —
 * but this makes the GI pipe rows explicit and editable like any other
 * material, and is the template for setting the same fields on any other
 * material that needs them (e.g. via a future edit screen).
 *
 * Safe to re-run. Usage: npx tsx --env-file=.env.local src/scripts/migrate-counted-unit.ts
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { Material } from "../server/models/material";
import { GI_PIPE_METERS_PER_PIECE } from "../lib/format";

const MONGODB_URI = requireEnv("MONGODB_URI");
const GI_PIPE_NAME_RE = /^G\.I\.PIPES\b/i;

async function main() {
  await mongoose.connect(MONGODB_URI);

  const result = await Material.updateMany(
    { unit: "Mtr", name: GI_PIPE_NAME_RE, countedUnit: { $in: [null, undefined] } },
    { $set: { countedUnit: "Nos", countedUnitSize: GI_PIPE_METERS_PER_PIECE } }
  );
  console.log(`Material: backfilled countedUnit on ${result.modifiedCount} GI pipe SKUs`);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
