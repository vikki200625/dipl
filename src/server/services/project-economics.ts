import mongoose from "mongoose";
import { Project } from "@/server/models/project";
import { ProjectMaterial } from "@/server/models/project-material";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { ProjectCost } from "@/server/models/project-cost";
import { BoqItem } from "@/server/models/boq-item";
import { resolveCatalogItems } from "@/server/services/catalog";
import type { IPriceBand } from "@/server/models/project-site-log";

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
  planned: number;
  allocated: number;
  consumed: number;
  returned: number;
  balance: number;
  balanceValue: number;
  /** billable rows are charged to the client; non-billable rows are free issues. */
  billingType: "billable" | "non-billable";
  /** e.g. "Tax Invoice 345/2026-27" for a free issue */
  referenceNo?: string;
  /** which catalogue this came from — the old Product/SKU master, or the Material catalogue */
  source: "product" | "material";
  /** Price applied at site on a given day: rate, quantity, value, date. */
  priceBreakdown: { rate: number; quantity: number; value: number; date?: Date }[];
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
      if (r.allocated > 0)
        acc.bands.push({ rate: item.purchasePrice, quantity: r.allocated, value: r.allocated * item.purchasePrice });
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
            ? [{ rate: item.purchasePrice, quantity: r.allocated, value: r.allocated * item.purchasePrice }]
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
    bands: { rate: number; quantity: number; value: number; date?: Date }[][];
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
              {
                $cond: [
                  { $gt: [{ $size: { $ifNull: ["$priceBands", []] } }, 0] },
                  {
                    $map: {
                      input: "$priceBands",
                      as: "b",
                      in: {
                        rate: "$$b.rate",
                        quantity: "$$b.quantity",
                        value: "$$b.value",
                        // The day it reached site, never the day the PO/requirement was raised.
                        date: { $ifNull: ["$deliveredAt", "$date"] },
                      },
                    },
                  },
                  // Old logs have no bands: fall back to their single rate/quantity.
                  [{
                    rate: "$rate",
                    quantity: "$quantity",
                    value: { $multiply: ["$quantity", "$rate"] },
                    date: { $ifNull: ["$deliveredAt", "$date"] },
                  }],
                ],
              },
              [],
            ],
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
    const arrivals = (r.arrivalDates ?? []).flat().filter(Boolean) as Date[];
    const sources = (r.sources ?? []).filter(Boolean) as ("vendor" | "inventory")[];
    const references = (r.references ?? []).filter(Boolean) as string[];
    const vendors = (r.v ?? []).map((v) => v.vendorName).filter(Boolean) as string[];
    // Older free issues were raised with rate 0. DIPL still paid for them —
    // fall back to the material's stock purchase price so their cost is shown.
    const stockPrice = r.stock?.[0]?.purchasePrice ?? 0;
    const effectiveRate =
      billingType === "non-billable" && !(r.rate > 0) && stockPrice > 0 ? stockPrice : r.rate ?? 0;
    const bands =
      billingType === "non-billable" && stockPrice > 0
        ? rawBands.map((b) => (b.rate > 0 ? b : { ...b, rate: stockPrice, value: b.quantity * stockPrice }))
        : rawBands;
    const acc = merged.get(key);
    if (acc) {
      acc.allocated += r.allocated;
      acc.consumed += r.consumed;
      acc.returned += r.returned;
      acc.bands.push(...bands);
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
        issueSources: sources,
        vendors,
        references,
        arrivalDates: arrivals,
      });
    }
  }

  return [...merged.values()].map((acc) => {
    const balance = Math.max(0, acc.allocated - acc.consumed - acc.returned);

    // One row per rate AND day — a material can be bought at different prices
    // on different days, and the day recorded is when it arrived at site.
    const byBand = new Map<string, { rate: number; quantity: number; value: number; date?: Date }>();
    for (const b of acc.bands) {
      if (!(b.quantity > 0)) continue;
      const rate = Math.round(b.rate * 100) / 100;
      const date = b.date ? new Date(b.date) : undefined;
      const day = date ? date.toISOString().slice(0, 10) : "";
      const key = `${rate}\u0000${day}`;
      const cur = byBand.get(key) ?? { rate, quantity: 0, value: 0, ...(date ? { date } : {}) };
      cur.quantity += b.quantity;
      cur.value += b.value;
      byBand.set(key, cur);
    }
    const priceBreakdown = [...byBand.values()]
      .map((b) => {
        const quantity = r4(b.quantity);
        return {
          rate: b.rate,
          quantity,
          value: r2(quantity * b.rate),
          ...(b.date ? { date: b.date } : {}),
        };
      })
      .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) || a.rate - b.rate);
    const bandQty = priceBreakdown.reduce((s, b) => s + b.quantity, 0);

    // Rate is the weighted average cost, for billable and non-billable alike —
    // DIPL pays for non-billable items too, they just aren't charged to the client.
    const rate =
      bandQty > 0
        ? Math.round((priceBreakdown.reduce((s, b) => s + b.value, 0) / bandQty) * 10000) / 10000
        : acc.rate;

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- internal slices are not part of the API row
    const { bands: _bands, ...row } = acc;
    return {
      ...row,
      planned: r4(row.planned),
      allocated: r4(row.allocated),
      consumed: r4(row.consumed),
      returned: r4(row.returned),
      rate,
      balance: r4(balance),
      balanceValue: r2(balance * rate),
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
    const materialConsumed = r2(mine.reduce((s, r) => s + r.consumed * r.rate, 0));
    const nonBillableRows = mine.filter((r) => r.billingType === "non-billable");
    const nonBillableCost = r2(nonBillableRows.reduce((s, r) => s + r.consumed * r.rate, 0));
    const nonBillableAllocated = r2(nonBillableRows.reduce((s, r) => s + r.allocated * r.rate, 0));
    const labour = r2(costOf("labour"));
    const other = r2(costOf("transport") + costOf("overhead") + costOf("other"));
    const totalCost = r2(materialConsumed + labour + other);
    const contribution = r2(earned - totalCost);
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
      materialAllocated: r2(mine.reduce((s, r) => s + r.allocated * r.rate, 0)),
      materialConsumed,
      nonBillableCost,
      nonBillableAllocated,
      materialReturned: r2(mine.reduce((s, r) => s + r.returned * r.rate, 0)),
      atSite: r2(mine.reduce((s, r) => s + r.balanceValue, 0)),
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
        materialVariance: b && earned > 0 ? r2(materialConsumed - materialEarned) : null,
        labourEarned,
        labourVariance: b && earned > 0 ? r2(labour - labourEarned) : null,
      },
    };
  });

  return { economics, materials: allRows };
}
