/**
 * One-off data fix for the billing-type flow gap:
 *
 * 1. Backfill: materials imported before `billingType` existed have no value
 *    at all. Every unmarked material is billable by convention (the schema
 *    default), so make that explicit — "marked non-billable" then means the
 *    same thing everywhere.
 * 2. Direct dispatches were stamped billable because the dispatch endpoint
 *    defaulted to billable instead of inheriting the material's marking
 *    (e.g. Evana Heights' 34 logs and Sagar Manthan's 21 on 2026-12-13).
 *    Flip mis-stamped logs back to their catalogue marking — but only
 *    direct-dispatch-classified logs (no expected date, no PO delivery
 *    receipt, no stock transfer): vendor-PO and requirement logs carry an
 *    explicit per-line billing choice that may legitimately differ from
 *    the catalogue, and those are left untouched.
 *
 * Rates/bands on the flipped logs are left untouched — they remain the
 * purchase cost DIPL paid; only the billing nature changes.
 *
 * 3. Legacy PO lines have no billingType at all; receipts fall back to the PO
 *    header, which defaults to billable — so lines whose material is marked
 *    non-billable would be received as billable. Backfill each unmarked line
 *    from its material's marking, except on whole-PO-non-billable orders
 *    (header override), whose lines are stamped non-billable to match.
 * 4. A few legacy dispatch logs carry rate > 0 but value = 0 (no bands).
 *    Repair value to quantity × rate.
 *
 * Safe to re-run. Usage: npx tsx --env-file=.env.local src/scripts/fix-billing-type-flow.ts
 * (Targets whatever MONGODB_URI points at — local by .env.local, or live with
 * an explicit MONGODB_URI env var.)
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { Material } from "../server/models/material";
import { Project } from "../server/models/project";
import { PrimaryOrder } from "../server/models/primary-order";
import { ProjectSiteLog } from "../server/models/project-site-log";

const MONGODB_URI = requireEnv("MONGODB_URI");

async function main() {
  await mongoose.connect(MONGODB_URI);

  const backfilled = await Material.updateMany(
    { $or: [{ billingType: { $exists: false } }, { billingType: null }] },
    { $set: { billingType: "billable" } },
  );
  console.log(`Materials: marked ${backfilled.modifiedCount} unmarked material(s) billable`);

  const nonBillableIds = new Set(
    (await Material.find({ billingType: "non-billable" }).select("_id").lean()).map((m) => String(m._id)),
  );
  const billingOf = (l: { billingType?: string; complimentary?: boolean }) =>
    l.billingType === "non-billable" || (l.billingType === undefined && l.complimentary) ? "non-billable" : "billable";
  // Direct-dispatch class only: no expected date (requirement), no PO delivery
  // receipt / vendor source (vendor PO), no stock transfer number (transfer).
  const isDirectDispatch = (l: {
    expectedDate?: unknown;
    deliveryReceipt?: unknown;
    source?: string;
    stockTransferNo?: string;
  }) =>
    !l.expectedDate && !l.deliveryReceipt && l.source !== "vendor" && !l.stockTransferNo;

  const logs = await ProjectSiteLog.find({ type: "dispatch" })
    .select("_id project material productId billingType complimentary expectedDate deliveryReceipt source stockTransferNo")
    .lean();
  const toFlip = logs.filter(
    (l) => isDirectDispatch(l) && billingOf(l) !== "non-billable" && nonBillableIds.has(String(l.material)),
  );
  if (toFlip.length) {
    await ProjectSiteLog.updateMany(
      { _id: { $in: toFlip.map((l) => l._id) } },
      { $set: { billingType: "non-billable", complimentary: true } },
    );
  }
  const projectNames = new Map(
    (await Project.find({ _id: { $in: [...new Set(toFlip.map((l) => l.project))] } })
      .select("projectId name")
      .lean())
      .map((p) => [String(p._id), `${p.projectId} ${p.name}`]),
  );
  const byProject = new Map<string, string[]>();
  for (const l of toFlip) {
    const label = projectNames.get(String(l.project)) ?? String(l.project);
    byProject.set(label, [...(byProject.get(label) ?? []), l.productId]);
  }
  for (const [label, skus] of byProject)
    console.log(`${label}: flipped ${skus.length} dispatch log(s) to non-billable: ${skus.join(", ")}`);
  if (!toFlip.length) console.log("No mis-stamped direct-dispatch logs found");

  /* ── 3. legacy PO lines: stamp billingType (material marking, or the
        whole-PO non-billable header override) ── */
  const markingById = new Map(
    (await Material.find({}).select("billingType").lean()).map((m) => [String(m._id), m.billingType === "non-billable" ? "non-billable" : "billable"]),
  );
  const orders = await PrimaryOrder.find({}).select("orderNo billingType lines").lean();
  let poLinesFixed = 0;
  const poOps: Array<{ updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } }> = [];
  for (const o of orders) {
    const lines = (o.lines ?? []) as Array<Record<string, unknown> & { material?: unknown; billingType?: string }>;
    if (!lines.some((l) => !l.billingType)) continue;
    const headerNonBillable = o.billingType === "non-billable";
    const newLines = lines.map((l) => ({
      ...l,
      billingType: l.billingType ?? (headerNonBillable ? "non-billable" : markingById.get(String(l.material)) ?? "billable"),
    }));
    const changed = newLines.filter((l, i) => l.billingType !== lines[i].billingType).length;
    if (!changed) continue;
    poLinesFixed += changed;
    poOps.push({ updateOne: { filter: { _id: o._id }, update: { $set: { lines: newLines } } } });
    console.log(`  ${o.orderNo}: stamped billingType on ${changed} line(s)${headerNonBillable ? " (whole-PO non-billable)" : ""}`);
  }
  if (poOps.length) await PrimaryOrder.bulkWrite(poOps);
  console.log(`PO lines: stamped ${poLinesFixed} line(s) across ${poOps.length} order(s)`);

  /* ── 4. legacy dispatch logs with rate but no value ── */
  const valueFixed = await ProjectSiteLog.updateMany(
    {
      type: "dispatch",
      rate: { $gt: 0 },
      $or: [{ value: { $in: [null, 0] } }],
      $and: [{ $or: [{ priceBands: { $size: 0 } }, { priceBands: { $exists: false } }] }],
    },
    [{ $set: { value: { $multiply: ["$quantity", "$rate"] } } }],
    { updatePipeline: true },
  );
  console.log(`Dispatch logs: repaired value on ${valueFixed.modifiedCount} log(s) with rate but no value`);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
