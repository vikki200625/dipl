import mongoose from "mongoose";
import { Project } from "@/server/models/project";
import { ProjectMaterial } from "@/server/models/project-material";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { ProjectCost } from "@/server/models/project-cost";
import { BoqItem } from "@/server/models/boq-item";
import { resolveCatalogItems } from "@/server/services/catalog";
import type { IPriceBand } from "@/server/models/project-site-log";
import * as X from "@/lib/exact-money";
import { fifoCost, bandsCost, type CostBand } from "@/lib/fifo-cost";

export const SITE_MOVES = ["site_issue", "consumed", "site_return", "dispatch", "returned"] as const;

export interface MaterialRow {
  projectId: string;
  projectCode: string;
  productId: string;
  sku: string;
  name: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  category: string;
  rate: number;
  /** Exact text of `rate` (the price of the next unused batch). */
  rateExact?: string;
  /** What is still at site, oldest batch first, each at its own exact rate — never blended. */
  remainingBands?: { quantity: number; rate: string }[];
  planned: number;
  allocated: number;
  consumed: number;
  returned: number;
  balance: number;
  /** Cost of the delivered stock still at site: its price batches taken first-in-first-out, never an average. */
  balanceValue: number;
  balanceValueExact: string;
  /** Cost of what was delivered / consumed / returned, each unit at the rate of the batch it came from (FIFO). */
  allocatedValue: number;
  allocatedValueExact: string;
  consumedValue: number;
  consumedValueExact: string;
  returnedValue: number;
  returnedValueExact: string;
  /** billable rows are charged to the client; non-billable rows are free issues. */
  billingType: "billable" | "non-billable";
  /** e.g. "Tax Invoice 345/2026-27" for a free issue */
  referenceNo?: string;
  /** which catalogue this came from — the old Product/SKU master, or the Material catalogue */
  source: "product" | "material";
  /** Price applied at site on a given day: rate, quantity, value, date. */
  priceBreakdown: { rate: number; rateExact: string; quantity: number; value: number; valueExact: string; date?: Date }[];
  /** Free-issue provenance collected across the row's movements. */
  issueSources: ("vendor" | "inventory")[];
  vendors: string[];
  references: string[];
  /** Dates the material actually arrived at site (deliveredAt), not when raised. */
  arrivalDates: Date[];
}

export interface ProjectEconomics {
  id: string;
  code: string;
  name: string;
  status: string;
  location: string;
  progress: number;
  contractValue: number;
  earned: number;
  materialAllocated: number;
  materialConsumed: number;
  materialReturned: number;
  /** The same material figures as exact decimal text (nothing rounded). */
  materialAllocatedExact: string;
  materialConsumedExact: string;
  materialReturnedExact: string;
  atSiteExact: string;
  /** DIPL's cost of non-billable material CONSUMED at site — not charged to the client.
      Same consumed basis as materialConsumed, so billable = materialConsumed − nonBillableCost. */
  nonBillableCost: number;
  /** DIPL's cost of non-billable material ALLOCATED (delivered) to site, consumed or not. */
  nonBillableAllocated: number;
  atSite: number;
  labour: number;
  other: number;
  totalCost: number;
  contribution: number;
  margin: number | null;
  boq: {
    lines: number;
    supply: number;
    install: number;
    materialEarned: number;
    materialVariance: number | null;
    labourEarned: number;
    labourVariance: number | null;
  };
}

type Ids = mongoose.Types.ObjectId[];

interface MaterialAcc {
  projectId: string;
  productId: string;
  sku: string;
  name: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  category: string;
  rate: number;
  planned: number;
  allocated: number;
  consumed: number;
  returned: number;
  billingType: "billable" | "non-billable";
  referenceNo?: string;
  source: "product" | "material";
  /** Un-grouped price slices from both collections; collapsed into priceBreakdown at the end. */
  bands: IPriceBand[];
  /** Only the batches actually delivered to site, in arrival order — what consumed and returned units are costed from. */
  allocBands: IPriceBand[];
  issueSources: ("vendor" | "inventory")[];
  vendors: string[];
  references: string[];
  arrivalDates: Date[];
}

// One project + catalogue code + billing nature is one row. The same item can be
// billed on one requirement and supplied free on another, so those stay separate.
const materialKey = (projectId: string, code: string, billingType: "billable" | "non-billable" = "billable") =>
  `${projectId}\u0000${code}\u0000${billingType}`;

/** Money to 2dp, quantities to 4dp — kills float dust (e.g. 229.52999999999997) at the source. */
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * The price slices behind one site movement: its stored batches (with their exact text), or a single
 * slice from the movement's own rate for old rows. The day is when it reached site, never when it was raised.
 */
const MOVEMENT_BANDS = {
  $cond: [
    { $gt: [{ $size: { $ifNull: ["$priceBands", []] } }, 0] },
    {
      $map: {
        input: "$priceBands",
        as: "b",
        in: {
          rate: "$$b.rate",
          rateExact: "$$b.rateExact",
          quantity: "$$b.quantity",
          value: "$$b.value",
          valueExact: "$$b.valueExact",
          date: { $ifNull: ["$deliveredAt", "$date"] },
        },
      },
    },
    [
      {
        rate: "$rate",
        rateExact: "$rateExact",
        quantity: "$quantity",
        value: { $multiply: ["$quantity", "$rate"] },
        valueExact: "$valueExact",
        date: { $ifNull: ["$deliveredAt", "$date"] },
      },
    ],
  ],
};

/**
 * Build material rows from BOTH old ProjectMaterial AND new ProjectSiteLog collections,
 * merged by project + catalogue code so the same physical item never appears twice.
 *
 * ProjectMaterial carries "planned" (Expected Materials, set from either catalogue) plus
 * legacy allocated/consumed/returned for items still tracked the old way via StockTransaction.
 * ProjectSiteLog carries the live dispatch/consumed/returned ledger for the Material
 * catalogue (the Requirement → Dispatch → Material-arrived flow). The same Material item
 * can have a planned row in one collection and an allocated row in the other — resolved
 * against whichever catalogue it actually belongs to and merged by that catalogue's own
 * code (sku / productId), not by which collection or which _id happened to record it.
 */
async function materialRows(ids: Ids): Promise<Omit<MaterialRow, "projectCode">[]> {
  const merged = new Map<string, MaterialAcc>();

  // ── Old system: ProjectMaterial, resolved against either catalogue ──
  const oldDocs = await ProjectMaterial.find({ project: { $in: ids } }).lean();
  const catalog = await resolveCatalogItems(oldDocs.map((r) => r.product));

  for (const r of oldDocs) {
    const item = catalog.get(String(r.product));
    if (!item) continue; // catalogue item was deleted since
    // Planned rows inherit the catalogue's billing marking, so a requirement
    // raised from this row defaults to the right nature instead of billable.
    const itemBilling: "billable" | "non-billable" = item.billingType === "non-billable" ? "non-billable" : "billable";
    const key = materialKey(String(r.project), item.sku, itemBilling);
    const acc = merged.get(key);
    if (acc) {
      acc.planned += r.planned ?? 0;
      acc.allocated += r.allocated;
      acc.consumed += r.consumed;
      acc.returned += r.returned;
      if (r.allocated > 0) {
        const legacy = { rate: item.purchasePrice, quantity: r.allocated, value: Number(X.mulTexts(r.allocated, item.purchasePrice)) };
        acc.bands.push(legacy);
        acc.allocBands.push(legacy);
      }
      const first = (r as { firstIssuedAt?: Date }).firstIssuedAt;
      if (first) acc.arrivalDates.push(first);
    } else {
      merged.set(key, {
        projectId: String(r.project),
        productId: String(r.product),
        sku: item.sku,
        name: item.name,
        size: item.size,
        unit: item.unit,
        countedUnit: item.countedUnit,
        countedUnitSize: item.countedUnitSize,
        category: item.category,
        rate: item.purchasePrice,
        planned: r.planned ?? 0,
        allocated: r.allocated,
        consumed: r.consumed,
        returned: r.returned,
        billingType: itemBilling,
        source: item.source,
        // Legacy rows only know the catalogue price; newer logs add their own bands below.
        bands:
          r.allocated > 0
            ? [{ rate: item.purchasePrice, quantity: r.allocated, value: Number(X.mulTexts(r.allocated, item.purchasePrice)) }]
            : [],
        allocBands:
          r.allocated > 0
            ? [{ rate: item.purchasePrice, quantity: r.allocated, value: Number(X.mulTexts(r.allocated, item.purchasePrice)) }]
            : [],
        // Legacy ProjectMaterial rows were issued from godown stock (the old
        // StockTransaction flow) — there was never a vendor on them.
        issueSources: r.allocated > 0 || r.consumed > 0 ? (["inventory"] as ("vendor" | "inventory")[]) : [],
        vendors: [],
        references: [],
        arrivalDates: (r as { firstIssuedAt?: Date }).firstIssuedAt
          ? [(r as { firstIssuedAt?: Date }).firstIssuedAt!]
          : [],

      });
    }
  }

  // ── New system: ProjectSiteLog → materials ──
  const newRows = await ProjectSiteLog.aggregate<{
    _id: { project: mongoose.Types.ObjectId; material: mongoose.Types.ObjectId; productId: string; billingType: string };
    rate: number;
    referenceNo?: string;
    allocated: number;
    consumed: number;
    returned: number;
    // One array of bands per counted movement; flattened below.
    bands: IPriceBand[][];
    allocBands: IPriceBand[][];
    // One array of arrival dates per delivered movement; flattened below.
    arrivalDates: Date[][];
    sources: ("vendor" | "inventory")[];
    references: string[];
    vendorIds: mongoose.Types.ObjectId[];
    v: { vendorName?: string }[];
    stock: { purchasePrice?: number }[];
    m: { name: string; size?: string; unit: string; category: string; countedUnit?: string; countedUnitSize?: number };
  }>([
    { $match: { project: { $in: ids } } },
    // Arrival order, then creation order: the batches of one item are costed oldest-first, deterministically.
    { $sort: { deliveredAt: 1, date: 1, createdAt: 1, _id: 1 } },
    {
      $group: {
        _id: {
          project: "$project",
          material: "$material",
          productId: "$productId",
          // Legacy rows may have no billingType but do have `complimentary`.
          // Precedence (same as supply-register/GRN-excel): an explicit billingType
          // wins; only when it is absent does complimentary decide.
          billingType: {
            $cond: [
              { $eq: ["$billingType", "non-billable"] },
              "non-billable",
              {
                $cond: [
                  { $and: [{ $eq: [{ $ifNull: ["$billingType", ""] }, ""] }, { $eq: ["$complimentary", true] }] },
                  "non-billable",
                  "billable",
                ],
              },
            ],
          },
        },
        rate: { $first: "$rate" },
        referenceNo: { $first: "$referenceNo" },
        // "In transit" dispatches have already left inventory, but only count toward
        // Allocated once delivery at site is confirmed. Their bands must not count yet.
        allocated: {
          $sum: {
            $cond: [{ $and: [{ $eq: ["$type", "dispatch"] }, { $eq: ["$deliveryStatus", "delivered"] }] }, "$quantity", 0],
          },
        },
        consumed: { $sum: { $cond: [{ $eq: ["$type", "consumed"] }, "$quantity", 0] } },
        returned: { $sum: { $cond: [{ $eq: ["$type", "returned"] }, "$quantity", 0] } },
        bands: {
          $push: {
            $cond: [
              {
                $or: [
                  { $eq: ["$type", "consumed"] },
                  { $eq: ["$type", "returned"] },
                  { $and: [{ $eq: ["$type", "dispatch"] }, { $eq: ["$deliveryStatus", "delivered"] }] },
                ],
              },
              MOVEMENT_BANDS,
              [],
            ],
          },
        },
        // Delivered batches only — the basis consumed and returned units are costed from.
        allocBands: {
          $push: {
            $cond: [{ $and: [{ $eq: ["$type", "dispatch"] }, { $eq: ["$deliveryStatus", "delivered"] }] }, MOVEMENT_BANDS, []],
          },
        },
        arrivalDates: {
          $push: {
            $cond: [
              { $and: [{ $eq: ["$type", "dispatch"] }, { $eq: ["$deliveryStatus", "delivered"] }] },
              [{ $ifNull: ["$deliveredAt", "$date"] }],
              [],
            ],
          },
        },
        // Old rows predate the `source` field (they exist with source: null) —
        // those stock movements came from our own godown, never from a vendor.
        sources: { $addToSet: { $ifNull: ["$source", "inventory"] } },
        references: { $addToSet: "$referenceNo" },
        vendorIds: { $addToSet: "$vendor" },
      },
    },
    { $lookup: { from: "materials", localField: "_id.material", foreignField: "_id", as: "m" } },
    { $unwind: "$m" },
    { $lookup: { from: "vendors", localField: "vendorIds", foreignField: "_id", as: "v" } },
    { $lookup: { from: "inventorylogs", localField: "_id.material", foreignField: "material", as: "stock" } },
  ]);

  for (const r of newRows) {
    const billingType = r._id.billingType as "billable" | "non-billable";
    const key = materialKey(String(r._id.project), r._id.productId, billingType);
    const rawBands = (r.bands ?? []).flat();
    const rawAlloc = (r.allocBands ?? []).flat();
    const arrivals = (r.arrivalDates ?? []).flat().filter(Boolean) as Date[];
    const sources = (r.sources ?? []).filter(Boolean) as ("vendor" | "inventory")[];
    const references = (r.references ?? []).filter(Boolean) as string[];
    const vendors = (r.v ?? []).map((v) => v.vendorName).filter(Boolean) as string[];
    // Older free issues were raised with rate 0. DIPL still paid for them —
    // fall back to the material's stock purchase price so their cost is shown.
    const stockPrice = r.stock?.[0]?.purchasePrice ?? 0;
    const effectiveRate =
      billingType === "non-billable" && !(r.rate > 0) && stockPrice > 0 ? stockPrice : r.rate ?? 0;
    const withStockPrice = (list: IPriceBand[]) =>
      billingType === "non-billable" && stockPrice > 0
        ? list.map((b) =>
            b.rate > 0 ? b : { ...b, rate: stockPrice, rateExact: undefined, value: Number(X.mulTexts(b.quantity, stockPrice)), valueExact: undefined }
          )
        : list;
    const bands = withStockPrice(rawBands);
    const allocBands = withStockPrice(rawAlloc);
    const acc = merged.get(key);
    if (acc) {
      acc.allocated += r.allocated;
      acc.consumed += r.consumed;
      acc.returned += r.returned;
      acc.bands.push(...bands);
      acc.allocBands.push(...allocBands);
      for (const day of arrivals)
        if (!acc.arrivalDates.some((d) => d.toISOString().slice(0, 10) === day.toISOString().slice(0, 10)))
          acc.arrivalDates.push(day);
      acc.arrivalDates.sort((a, b) => a.getTime() - b.getTime());
      for (const s of sources) if (!acc.issueSources.includes(s)) acc.issueSources.push(s);
      for (const x of vendors) if (!acc.vendors.includes(x)) acc.vendors.push(x);
      for (const x of references) if (!acc.references.includes(x)) acc.references.push(x);
      if (!acc.rate) acc.rate = effectiveRate;
    } else {
      merged.set(key, {
        projectId: String(r._id.project),
        // Must stay the real Material _id, same as the legacy branch above —
        // the Requirement modal dispatches straight off this field.
        productId: String(r._id.material),
        sku: r._id.productId,
        name: r.m.name,
        size: r.m.size,
        unit: r.m.unit,
        countedUnit: r.m.countedUnit,
        countedUnitSize: r.m.countedUnitSize,
        category: r.m.category,
        rate: effectiveRate,
        planned: 0,
        allocated: r.allocated,
        consumed: r.consumed,
        returned: r.returned,
        billingType,
        referenceNo: r.referenceNo || undefined,
        source: "material" as const,
        bands,
        allocBands,
        issueSources: sources,
        vendors,
        references,
        arrivalDates: arrivals,
      });
    }
  }

  return [...merged.values()].map((acc) => {
    const balance = Math.max(0, acc.allocated - acc.consumed - acc.returned);
    // Old records can hold a missing or invalid number; it counts as zero instead of breaking the whole page.
    const ex = (n: unknown) => X.exact(Number.isFinite(Number(n)) ? Number(n) : 0);
    const rateTextOf = (b: IPriceBand) => b.rateExact ?? X.toText(ex(b.rate));
    const dayOf = (b: IPriceBand) => (b.date ? new Date(b.date).toISOString().slice(0, 10) : "");

    // One row per exact rate AND day — a material can be bought at different prices on different
    // days, and the day recorded is when it arrived at site. Rates are never rounded or merged.
    const byBand = new Map<string, { rate: string; quantity: X.Exact; date?: Date }>();
    for (const b of acc.bands) {
      if (!(b.quantity > 0)) continue;
      const rate = rateTextOf(b);
      const date = b.date ? new Date(b.date) : undefined;
      const key = `${rate}\u0000${dayOf(b)}`;
      const cur = byBand.get(key) ?? { rate, quantity: X.exact(0), ...(date ? { date } : {}) };
      cur.quantity = X.add(cur.quantity, ex(b.quantity));
      byBand.set(key, cur);
    }
    const priceBreakdown = [...byBand.values()]
      .map((b) => {
        const value = X.mul(b.quantity, X.exact(b.rate));
        return {
          rate: Number(b.rate),
          rateExact: b.rate,
          quantity: X.toNumber(b.quantity),
          value: X.toNumber(value),
          valueExact: X.toText(value),
          ...(b.date ? { date: b.date } : {}),
        };
      })
      .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) || a.rate - b.rate);

    // Cost by batch, first in first out: delivered batches in arrival order; consumed units take
    // the oldest batch first, then returned units, and what is left is the stock still at site.
    // Each unit costs its own batch's rate — there is no blended average anywhere.
    const fallback = X.toText(ex(acc.rate));
    const ordered: CostBand[] = acc.allocBands
      .filter((b) => b.quantity > 0)
      .map((b, i) => ({ b, i }))
      .sort((x, y) => (x.b.date ? new Date(x.b.date).getTime() : 0) - (y.b.date ? new Date(y.b.date).getTime() : 0) || x.i - y.i)
      .map(({ b }) => ({ quantity: b.quantity, rate: rateTextOf(b) }));
    const orderedQty = ordered.reduce((sum, b) => X.add(sum, ex(b.quantity)), X.exact(0));
    const uncoveredAlloc = X.sub(ex(acc.allocated), orderedQty);
    let allocatedValue = bandsCost(ordered);
    if (X.cmp(uncoveredAlloc, X.exact(0)) > 0) allocatedValue = X.add(allocatedValue, X.mul(uncoveredAlloc, X.exact(fallback)));
    const consumedFifo = fifoCost(ordered, Number.isFinite(acc.consumed) ? acc.consumed : 0, fallback);
    const returnedFifo = fifoCost(consumedFifo.rest, Number.isFinite(acc.returned) ? acc.returned : 0, fallback);
    const restQty = returnedFifo.rest.reduce((sum, b) => X.add(sum, ex(b.quantity)), X.exact(0));
    let balanceValue = bandsCost(returnedFifo.rest);
    const gap = X.sub(ex(balance), restQty);
    if (X.cmp(gap, X.exact(0)) > 0) balanceValue = X.add(balanceValue, X.mul(gap, X.exact(fallback)));
    // The row's single rate is the price of the next batch to be used — a real price, never an average.
    const rate = Number(returnedFifo.rest[0]?.rate ?? ordered[ordered.length - 1]?.rate ?? fallback);

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- internal slices are not part of the API row
    const { bands: _bands, allocBands: _allocBands, ...row } = acc;
    return {
      ...row,
      planned: r4(row.planned),
      allocated: r4(row.allocated),
      consumed: r4(row.consumed),
      returned: r4(row.returned),
      rate,
      rateExact: returnedFifo.rest[0]?.rate ?? ordered[ordered.length - 1]?.rate ?? fallback,
      remainingBands: [
        ...returnedFifo.rest,
        ...(X.cmp(gap, X.exact(0)) > 0 ? [{ quantity: X.toNumber(gap), rate: fallback }] : []),
      ],
      balance: r4(balance),
      balanceValue: X.toNumber(balanceValue),
      balanceValueExact: X.toText(balanceValue),
      allocatedValue: X.toNumber(allocatedValue),
      allocatedValueExact: X.toText(allocatedValue),
      consumedValue: X.toNumber(consumedFifo.value),
      consumedValueExact: X.toText(consumedFifo.value),
      returnedValue: X.toNumber(returnedFifo.value),
      returnedValueExact: X.toText(returnedFifo.value),
      priceBreakdown,
    };
  });
}

export async function computeEconomics(filter: Record<string, unknown> = {}) {
  const projects = await Project.find({ isDeleted: { $ne: true }, ...filter })
    .select("projectId name status location progress budget")
    .sort({ budget: -1 })
    .lean<
      { _id: mongoose.Types.ObjectId; projectId: string; name: string; status: string; location?: string; progress?: number; budget?: number }[]
    >();
  const ids = projects.map((p) => p._id);

  const [materials, costs, boq] = await Promise.all([
    materialRows(ids),
    ProjectCost.aggregate<{ _id: { project: mongoose.Types.ObjectId; type: string }; amount: number }>([
      { $match: { project: { $in: ids } } },
      { $group: { _id: { project: "$project", type: "$type" }, amount: { $sum: "$amount" } } },
    ]),
    BoqItem.aggregate<{ _id: mongoose.Types.ObjectId; lines: number; supply: number; install: number }>([
      { $match: { project: { $in: ids } } },
      {
        $group: {
          _id: "$project",
          lines: { $sum: 1 },
          supply: { $sum: { $multiply: ["$quantity", "$supplyRate"] } },
          install: { $sum: { $multiply: ["$quantity", "$installRate"] } },
        },
      },
    ]),
  ]);

  const codeById = new Map(projects.map((p) => [String(p._id), p.projectId]));
  const allRows: MaterialRow[] = materials.map((m) => ({ ...m, projectCode: codeById.get(m.projectId) ?? "" }));

  const economics: ProjectEconomics[] = projects.map((p) => {
    const id = String(p._id);
    const mine = allRows.filter((r) => r.projectId === id);
    const b = boq.find((x) => String(x._id) === id);
    const costOf = (t: string) =>
      costs.filter((c) => String(c._id.project) === id && c._id.type === t).reduce((s, c) => s + c.amount, 0);

    const progress = p.progress ?? 0;
    const pct = progress / 100;
    const boqSupply = r2(b?.supply ?? 0);
    const boqInstall = r2(b?.install ?? 0);
    const contractValue = r2(b ? boqSupply + boqInstall : p.budget ?? 0);
    const earned = r2(contractValue * pct);
    // Material money is summed exactly from each row's FIFO batch cost — no average rate, no rounding.
    const sumExact = (rows: MaterialRow[], k: "consumedValueExact" | "allocatedValueExact" | "returnedValueExact" | "balanceValueExact") =>
      X.sumTexts(rows.map((r) => r[k]));
    const materialConsumedExact = sumExact(mine, "consumedValueExact");
    const materialConsumed = Number(materialConsumedExact);
    const nonBillableRows = mine.filter((r) => r.billingType === "non-billable");
    const nonBillableCost = Number(sumExact(nonBillableRows, "consumedValueExact"));
    const nonBillableAllocated = Number(sumExact(nonBillableRows, "allocatedValueExact"));
    const materialAllocatedExact = sumExact(mine, "allocatedValueExact");
    const materialReturnedExact = sumExact(mine, "returnedValueExact");
    const atSiteExact = sumExact(mine, "balanceValueExact");
    const labour = r2(costOf("labour"));
    const other = r2(costOf("transport") + costOf("overhead") + costOf("other"));
    const totalCostExact = X.toText(X.add(X.exact(materialConsumedExact), X.add(X.exact(labour), X.exact(other))));
    const totalCost = Number(totalCostExact);
    const contribution = X.toNumber(X.sub(X.exact(earned), X.exact(totalCostExact)));
    const materialEarned = r2(boqSupply * pct);
    const labourEarned = r2(boqInstall * pct);

    return {
      id,
      code: p.projectId,
      name: p.name,
      status: p.status,
      location: p.location ?? "",
      progress,
      contractValue,
      earned,
      materialAllocated: Number(materialAllocatedExact),
      materialAllocatedExact,
      materialConsumed,
      materialConsumedExact,
      nonBillableCost,
      nonBillableAllocated,
      materialReturned: Number(materialReturnedExact),
      materialReturnedExact,
      atSite: Number(atSiteExact),
      atSiteExact,
      labour,
      other,
      totalCost,
      contribution,
      margin: earned > 0 ? contribution / earned : null,
      boq: {
        lines: b?.lines ?? 0,
        supply: boqSupply,
        install: boqInstall,
        materialEarned,
        materialVariance: b && earned > 0 ? X.toNumber(X.sub(X.exact(materialConsumedExact), X.exact(materialEarned))) : null,
        labourEarned,
        labourVariance: b && earned > 0 ? r2(labour - labourEarned) : null,
      },
    };
  });

  return { economics, materials: allRows };
}
