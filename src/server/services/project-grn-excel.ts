import ExcelJS from "exceljs";
import mongoose from "mongoose";
import { Challan } from "@/server/models/challan";
import { Grn } from "@/server/models/grn";
import { DeliveryReceipt } from "@/server/models/delivery-receipt";
import { PrimaryOrder } from "@/server/models/primary-order";
import { Project } from "@/server/models/project";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { ordinal } from "@/lib/format";
import { totalPieces, type PieceMark } from "@/lib/pieces";
import "@/server/models/material";
import "@/server/models/customer";

/**
 * GRN (goods received note) for a project, laid out as a challan summary:
 * one column per challan/delivery lot (never merged by day — two lots on the
 * same day get separate columns with only their own goods), one row per
 * material, totals across and down. A column's label is the supplier challan
 * entered on its invoice/receipt when there is one, otherwise the generated
 * challan number for that lot — never both.
 *
 * Only "delivered" dispatches count toward what the site has received, and
 * "returned" logs (stock transferred out of this project to another project or
 * back to inventory) count against it — so an item that was received and later
 * moved out shows its quantity decreased, as a minus in the day it left.
 * It is read live every time, so it always matches the current data.
 */

export interface GrnColumn {
  /** Stable column identity: receipt:<id> | transfer:<stockTransferNo> | challan:<challanNo> | supplier:<refs>@<day> | day:<day> */
  key: string;
  /** 0-based part (section) inside the single GRN this column belongs to. */
  part: number;
  day: string; // yyyy-mm-dd (UTC)
  challanNo: string | null;
  total: number;
}

export interface GrnPartSummary {
  index: number;
  total: number;
  cumulativeTotal: number;
}

/** Quantities to 4dp — kills float dust (e.g. 1194.6399999999999) in totals and Excel cells. */
const r4 = (n: number) => Math.round(n * 10000) / 10000;

export interface GrnItem {
  materialId: string;
  /** Catalogue code (e.g. INV345-01) so rows can be matched to the supply register. */
  productId: string;
  description: string;
  unit: string;
  category: string;
  /** A GRN records quantities only — prices never appear on it. */
  billingType: "billable" | "non-billable";
  referenceNo?: string;
  byColumn: Record<string, number>;
  /** Pipe only: hand-typed pieces per column (minus for a transfer out); absent when not fully known. */
  piecesByColumn: Record<string, number>;
  total: number;
  cumulative: number; // received from the 1st GRN up to this one
  /** Cumulative qty up to and including each part (0-based part index as string key). */
  cumulativeByPart: Record<string, number>;
  remark: string;
}

export interface GrnSummary {
  project: { _id: string; projectId: string; name: string; location?: string; customer?: { companyName: string } };
  parts: GrnPartSummary[];
  columns: GrnColumn[];
  items: GrnItem[];
  total: number;
  cumulativeTotal: number;
  billableTotal: number;
  nonBillableTotal: number;
  includesNonBillable: boolean;
}

interface ReceivedLine extends PieceMark {
  material: { _id: mongoose.Types.ObjectId; name: string; size?: string; make?: string; unit: string; category?: string } | null;
  productId: string;
  quantity: number;
  date: Date;
  note?: string;
  billingType?: "billable" | "non-billable";
  complimentary?: boolean;
  referenceNo?: string;
  /** The PO delivery (receipt) that produced this dispatch — ties the right invoice challan to the right day. */
  deliveryReceipt?: string | mongoose.Types.ObjectId | null;
  /** Stock transfer number when this movement came from a stock transfer. */
  stockTransferNo?: string;
  /** Dispatch source ("vendor" | "inventory") — picks the generated challan for the day when no supplier challan was entered. */
  source?: string;
}

export const dayOf = (d: Date) => new Date(d).toISOString().slice(0, 10);
const showDate = (day: string) => day.split("-").reverse().join("-");

/**
 * Every day this project has GRN activity: material delivered at site, or
 * material transferred out ("returned" logs). Return-only days count too, so a
 * transfer out can be picked up by the next GRN — showing the item as a minus —
 * even when nothing new arrived that day.
 */
export async function grnActivityDays(projectId: string | mongoose.Types.ObjectId) {
  const groups = await ProjectSiteLog.aggregate<{ _id: string }>([
    {
      $match: {
        project: new mongoose.Types.ObjectId(String(projectId)),
        quantity: { $gt: 0 },
        $or: [
          { type: "dispatch", deliveryStatus: "delivered" },
          { type: "returned" },
        ],
      },
    },
    { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$date" } } } },
  ]);
  return groups.map((g) => g._id).sort();
}

/**
 * The summary for one project. Scope is by challan lot when `lots` is given
 * (a manually-built GRN: exactly those lots, any dates), else by dispatch
 * `days` (legacy GRNs); left out, everything is included. Cumulative scope is
 * the union of `cumulativeLots` and `cumulativeDays` (GRNs up to and including
 * this one, in sequence order) — it defaults to this GRN's own scope.
 */
/** Everything needed to bucket a project's delivered/returned logs into GRN challan columns. */
async function grnContext(projectId: string) {
  const [lines, returnLines, challans, transferChallans] = await Promise.all([
    ProjectSiteLog.find({ project: projectId, type: "dispatch", deliveryStatus: "delivered" })
      .populate("material", "name size make unit category")
      .select("material productId quantity pieces piecesFor sendId date note billingType referenceNo complimentary deliveryReceipt stockTransferNo source")
      .sort({ date: 1, _id: 1 })
      .lean<ReceivedLine[]>(),
    // Stock moved OUT of this project (transferred to another project or back
    // to inventory) — written as "returned" logs by the transfer flow.
    ProjectSiteLog.find({ project: projectId, type: "returned" })
      .populate("material", "name size make unit category")
      .select("material productId quantity pieces piecesFor sendId date note billingType referenceNo complimentary stockTransferNo source")
      .sort({ date: 1, _id: 1 })
      .lean<ReceivedLine[]>(),
    Challan.find({ project: projectId }).select("challanNo dispatchDate source stockTransferNo").lean<{ challanNo: string; dispatchDate: string; source?: string; stockTransferNo?: string }[]>(),
    Challan.find({ project: projectId, stockTransferNo: { $exists: true } }).select("challanNo stockTransferNo").lean<{ challanNo: string; stockTransferNo: string }[]>(),
  ]);
  // Generated challans by day (+source): the fallback label for a lot whose
  // invoice/receipt carries no entered supplier challan.
  const generatedByDaySource = new Map<string, string>();
  const generatedByDay = new Map<string, string[]>();
  for (const c of challans) {
    generatedByDaySource.set(`${c.dispatchDate}|${c.source ?? ""}`, c.challanNo);
    const arr = generatedByDay.get(c.dispatchDate) ?? [];
    if (!arr.includes(c.challanNo)) arr.push(c.challanNo);
    generatedByDay.set(c.dispatchDate, arr);
  }
  const generatedFor = (day: string, source?: string): string | null => {
    if (source && generatedByDaySource.has(`${day}|${source}`)) return generatedByDaySource.get(`${day}|${source}`) ?? null;
    return generatedByDay.get(day)?.[0] ?? null;
  };
  // Transfer challans: stockTransferNo → challanNo (one-to-one)
  const transferChallanByTransferNo = new Map(transferChallans.map((c) => [c.stockTransferNo!, c.challanNo]));

  // The supplier's own challan number is captured on the invoice against the PO.
  // With per-lot receipts, each delivery's challan belongs to that delivery day
  // only. `deliveryReceipt` on a dispatch picks the exact invoice; older dispatches
  // with no receipt link fall back to any invoice on the PO for that day.
  const referenceNos = [...new Set(lines.map((l) => l.referenceNo).filter((r): r is string => !!r))];
  const orders = referenceNos.length
    ? await PrimaryOrder.find({ orderNo: { $in: referenceNos } })
        .select("_id orderNo")
        .lean<{ _id: unknown; orderNo: string }[]>()
    : [];
  const orderNoById = new Map(orders.map((o) => [String(o._id), o.orderNo]));

  // Per-receipt challan: receipt id → every distinct supplier challan number for
  // it (the receipt's own, plus every invoice it was billed on — a lot can be
  // billed across more than one invoice, each with its own challan).
  const receiptChallanById = new Map<string, string>();
  if (orders.length) {
    const receipts = await DeliveryReceipt.find({ primaryOrder: { $in: orders.map((o) => o._id) } })
      .select("_id invoices challanNumber")
      .lean<{ _id: unknown; invoices?: unknown[]; challanNumber?: string }[]>();
    const allInvoiceIds = receipts.flatMap((r) => r.invoices ?? []);
    const invoiceChallans = allInvoiceIds.length
      ? await VendorInvoice.find({ _id: { $in: allInvoiceIds } })
          .select("_id challanNumber")
          .lean<{ _id: unknown; challanNumber?: string }[]>()
      : [];
    const invoiceChallanById = new Map(invoiceChallans.map((i) => [String(i._id), i.challanNumber ?? ""]));
    for (const r of receipts) {
      const fromInvoices = (r.invoices ?? []).map((i) => invoiceChallanById.get(String(i))).filter((c): c is string => !!c);
      const challans = [...new Set([r.challanNumber, ...fromInvoices].filter((c): c is string => !!c))];
      if (challans.length) receiptChallanById.set(String(r._id), challans.join(" / "));
    }
  }

  // Legacy fallback: invoices on a PO with no per-lot receipt, matched by day via order no.
  const invoices = orders.length
    ? await VendorInvoice.find({
        primaryOrder: { $in: orders.map((o) => o._id) },
        challanNumber: { $nin: [null, ""] },
      })
        .select("challanNumber primaryOrder")
        .lean<{ challanNumber?: string; primaryOrder: unknown }[]>()
    : [];
  const challansByOrderNo = new Map<string, string[]>();
  for (const inv of invoices) {
    const orderNo = orderNoById.get(String(inv.primaryOrder));
    if (!orderNo || !inv.challanNumber) continue;
    const list = challansByOrderNo.get(orderNo) ?? [];
    if (!list.includes(inv.challanNumber)) list.push(inv.challanNumber);
    challansByOrderNo.set(orderNo, list);
  }

  /**
   * The GRN column a dispatch belongs to — per challan/lot, never merged by
   * day. Label precedence: entered supplier challan (receipt/invoice) wins;
   * the generated challan number is only the fallback when none was entered.
   */
  const columnFor = (l: ReceivedLine): { key: string; day: string; label: string | null } => {
    const day = dayOf(l.date);
    if (l.stockTransferNo) {
      return { key: `transfer:${l.stockTransferNo}`, day, label: transferChallanByTransferNo.get(l.stockTransferNo) ?? null };
    }
    if (l.deliveryReceipt) {
      const supplier = receiptChallanById.get(String(l.deliveryReceipt)) ?? null;
      return { key: `receipt:${String(l.deliveryReceipt)}`, day, label: supplier ?? generatedFor(day, l.source) };
    }
    const supplierList = l.referenceNo ? challansByOrderNo.get(l.referenceNo) : undefined;
    const generated = generatedFor(day, l.source);
    if (supplierList?.length) return { key: `supplier:${supplierList.join("|")}@${day}`, day, label: supplierList.join(" / ") };
    if (generated) return { key: `challan:${generated}`, day, label: generated };
    return { key: `day:${day}`, day, label: null };
  };

  return { lines, returnLines, columnFor };
}

export interface GrnLot {
  key: string;
  day: string;
  challanNo: string | null;
  lines: number;
  quantity: number;
}

/** Every challan lot with GRN activity for a project (delivered in, transfers out), net quantity per lot. */
export async function listGrnLots(projectId: string): Promise<GrnLot[]> {
  const { lines, returnLines, columnFor } = await grnContext(projectId);
  const lots = new Map<string, GrnLot>();
  const add = (l: ReceivedLine, sign: 1 | -1) => {
    if (!l.material || !(l.quantity > 0)) return;
    const { key, day, label } = columnFor(l);
    const lot = lots.get(key) ?? { key, day, challanNo: label, lines: 0, quantity: 0 };
    lot.lines++;
    lot.quantity = r4(lot.quantity + sign * l.quantity);
    lots.set(key, lot);
  };
  lines.forEach((l) => add(l, 1));
  returnLines.forEach((l) => add(l, -1));
  return [...lots.values()].sort((a, b) => a.day.localeCompare(b.day) || (a.challanNo ?? "").localeCompare(b.challanNo ?? "") || a.key.localeCompare(b.key));
}

export async function getGrnSummary(
  projectId: string,
  opts: { days?: string[]; cumulativeDays?: string[]; parts?: string[][] | null } = {},
) {
  const project = await Project.findById(projectId)
    .select("projectId name location customer")
    .populate("customer", "companyName")
    .lean<GrnSummary["project"]>();
  if (!project) return null;

  const { lines, returnLines, columnFor } = await grnContext(projectId);

  const inThis = opts.days ? new Set(opts.days) : null;
  const partsMode = Array.isArray(opts.parts);
  const partsCount = partsMode ? Math.max(1, (opts.parts ?? []).length) : 1;
  const partIndexByKey = new Map<string, number>();
  if (partsMode) (opts.parts ?? []).forEach((keys, idx) => keys.forEach((k) => partIndexByKey.set(k, idx)));
  const inCumulative = opts.cumulativeDays ? new Set(opts.cumulativeDays) : inThis;
  const cumulativeByPart = new Map<string, number[]>();
  // A transfer out rarely lands on a delivered day, so returns are in scope for
  // a GRN when they fall on one of its days OR between its first and last day —
  // the minus then nets into the GRN covering that period instead of vanishing
  // into the gap between two GRNs.
  const rangeOf = (set: Set<string> | null) => {
    if (!set?.size) return null;
    const days = [...set].sort();
    return { min: days[0], max: days[days.length - 1] };
  };
  const inScope = (day: string, set: Set<string> | null, range: { min: string; max: string } | null) =>
    !set || set.has(day) || (range !== null && day >= range.min && day <= range.max);
  const thisRange = rangeOf(inThis);
  const cumulativeRange = rangeOf(inCumulative);

  const columns = new Map<string, GrnColumn>();
  const items = new Map<string, GrnItem & { remarks: Set<string> }>();
  const cumulative = new Map<string, number>();
  // The rows behind each cell, to work out whether its piece count is fully known.
  const cells = new Map<string, { in: ReceivedLine[]; out: ReceivedLine[] }>();
  const addToCell = (item: GrnItem, column: string, l: ReceivedLine, side: "in" | "out") => {
    const k = `${item.materialId}|${item.billingType}|${column}`;
    const c = cells.get(k) ?? { in: [], out: [] };
    c[side].push(l);
    cells.set(k, c);
  };
  const piecesOf = (item: GrnItem) => {
    const out: Record<string, number> = {};
    for (const column of Object.keys(item.byColumn)) {
      const c = cells.get(`${item.materialId}|${item.billingType}|${column}`);
      if (!c) continue;
      const got = c.in.length ? totalPieces(c.in) : 0;
      const gone = c.out.length ? totalPieces(c.out) : 0;
      if (got !== undefined && gone !== undefined) out[column] = got - gone;
    }
    return out;
  };
  const billingOf = (l: ReceivedLine): "billable" | "non-billable" =>
    l.billingType === "non-billable" || (l.billingType === undefined && l.complimentary) ? "non-billable" : "billable";
  const ensureItem = (
    l: ReceivedLine,
    m: NonNullable<ReceivedLine["material"]>,
    billingType: "billable" | "non-billable",
  ): GrnItem & { remarks: Set<string> } => {
    const materialId = String(m._id);
    const key = `${materialId}|${billingType}`;
    const existing = items.get(key);
    if (existing) return existing;
    const item: GrnItem & { remarks: Set<string> } = {
      materialId,
      productId: l.productId,
      description: `${l.productId} · ${[...new Set([m.size, m.make, m.name].map((s) => s?.trim()).filter(Boolean))].join(" ").toUpperCase()}`,
      unit: (m.unit || "Nos").toUpperCase(),
      category: m.category ?? "",
      billingType,
      referenceNo: l.referenceNo,
      byColumn: {},
      piecesByColumn: {},
      total: 0,
      cumulative: 0,
      cumulativeByPart: {},
      remark: "",
      remarks: new Set<string>(),
    };
    items.set(key, item);
    return item;
  };

  for (const l of lines) {
    if (!l.material || !(l.quantity > 0)) continue;
    const material = l.material;
    const day = dayOf(l.date);
    const materialId = String(l.material._id);
    const billingType = billingOf(l);
    const { key: columnKey, label } = columnFor(l);
    const partIdx = partsMode ? partIndexByKey.get(columnKey) ?? null : null;
    const thisIncluded = partsMode ? partIdx != null : !inThis || inThis.has(day);
    const cumIncluded = partsMode
      ? partIdx != null || (inCumulative ? inScope(day, inCumulative, cumulativeRange) : false)
      : inCumulative
        ? inScope(day, inCumulative, cumulativeRange)
        : true;
    const k = `${materialId}|${billingType}`;
    if (cumIncluded) {
      if (partsMode) {
        const arr = cumulativeByPart.get(k) ?? Array.from({ length: partsCount }, () => 0);
        for (let p = partIdx ?? 0; p < partsCount; p++) arr[p] += l.quantity;
        cumulativeByPart.set(k, arr);
      } else {
        cumulative.set(k, (cumulative.get(k) ?? 0) + l.quantity);
      }
    }
    // Rows cover the cumulative scope too (like the RA-bill layout: later parts
    // still list earlier-part materials, blank in this part's columns, with cumulative qty).
    const item = cumIncluded || thisIncluded ? ensureItem(l, material, billingType) : null;
    if (!item || !thisIncluded) continue;
    const col = columns.get(columnKey) ?? {
      key: columnKey,
      part: partsMode ? partIdx! : 0,
      day,
      challanNo: label,
      total: 0,
    };
    col.total += l.quantity;
    columns.set(columnKey, col);

    item.byColumn[columnKey] = (item.byColumn[columnKey] ?? 0) + l.quantity;
    addToCell(item, columnKey, l, "in");
    item.total += l.quantity;
    if (l.referenceNo) item.remarks.add(l.referenceNo);
    if (l.note) item.remarks.add(l.note);
  }

  // Transfers out of this project: subtract, in the transfer's own challan
  // column, so the item's received quantity decreases and the minus is
  // visible under that challan.
  for (const l of returnLines) {
    if (!l.material || !(l.quantity > 0)) continue;
    const material = l.material;
    const day = dayOf(l.date);
    const materialId = String(l.material._id);
    // A transfer-out log is written as billable whatever the goods originally
    // were — net it against the row the material was actually received under
    // at this project (its billable row if it has one, else its non-billable).
    const billingType: "billable" | "non-billable" =
      items.has(`${materialId}|billable`) || !items.has(`${materialId}|non-billable`) ? "billable" : "non-billable";

    const { key: columnKey, label } = columnFor(l);
    const partIdx = partsMode ? partIndexByKey.get(columnKey) ?? null : null;
    const thisIncluded = partsMode ? partIdx != null : inScope(day, inThis, thisRange);
    const cumIncluded = partsMode
      ? partIdx != null || (inCumulative ? inScope(day, inCumulative, cumulativeRange) : false)
      : inCumulative
        ? inScope(day, inCumulative, cumulativeRange)
        : true;
    const k = `${materialId}|${billingType}`;
    if (cumIncluded) {
      if (partsMode) {
        const arr = cumulativeByPart.get(k) ?? Array.from({ length: partsCount }, () => 0);
        for (let p = partIdx ?? 0; p < partsCount; p++) arr[p] -= l.quantity;
        cumulativeByPart.set(k, arr);
      } else {
        cumulative.set(k, (cumulative.get(k) ?? 0) - l.quantity);
      }
    }
    const item = cumIncluded || thisIncluded ? ensureItem(l, material, billingType) : null;
    if (!item || !thisIncluded) continue;
    const col = columns.get(columnKey) ?? {
      key: columnKey,
      part: partsMode ? partIdx! : 0,
      day,
      challanNo: label ?? l.stockTransferNo ?? l.referenceNo ?? null,
      total: 0,
    };
    col.total -= l.quantity;
    columns.set(columnKey, col);

    item.byColumn[columnKey] = (item.byColumn[columnKey] ?? 0) - l.quantity;
    addToCell(item, columnKey, l, "out");
    item.total -= l.quantity;
    if (l.referenceNo) item.remarks.add(l.referenceNo);
    if (l.note) item.remarks.add(l.note);
  }

  const rows: GrnItem[] = [...items.values()]
    .map(({ remarks, ...item }) => {
      const k = `${item.materialId}|${item.billingType}`;
      if (partsMode) {
        const arr = cumulativeByPart.get(k) ?? [];
        return {
          ...item,
          byColumn: Object.fromEntries(Object.entries(item.byColumn).map(([ck, q]) => [ck, r4(q)])),
        piecesByColumn: piecesOf(item),
          total: r4(item.total),
          cumulative: r4(arr[arr.length - 1] ?? item.total),
          cumulativeByPart: Object.fromEntries(arr.map((v, i) => [String(i), r4(v)])),
          remark: [...remarks].join(" / "),
        };
      }
      const cum = r4(cumulative.get(k) ?? item.total);
      return {
        ...item,
        byColumn: Object.fromEntries(Object.entries(item.byColumn).map(([ck, q]) => [ck, r4(q)])),
        piecesByColumn: piecesOf(item),
        total: r4(item.total),
        cumulative: cum,
        cumulativeByPart: { "0": cum },
        remark: [...remarks].join(" / "),
      };
    })
    .sort((a, b) =>
      a.billingType.localeCompare(b.billingType) ||
      a.category.localeCompare(b.category) ||
      a.description.localeCompare(b.description));
  const cols = [...columns.values()]
    .sort((a, b) => a.day.localeCompare(b.day) || (a.challanNo ?? "").localeCompare(b.challanNo ?? "") || a.key.localeCompare(b.key))
    .map((c) => ({ ...c, total: r4(c.total) }));

  const parts: GrnPartSummary[] = Array.from({ length: partsMode ? partsCount : 1 }, (_, index) => ({
    index,
    total: r4(cols.filter((c) => c.part === index).reduce((s, c) => s + c.total, 0)),
    cumulativeTotal: r4(rows.reduce((s, it) => s + (it.cumulativeByPart[String(index)] ?? 0), 0)),
  })).filter((p) => cols.some((c) => c.part === p.index));

  return {
    project: { ...project, _id: String(project._id) },
    parts: parts.length ? parts : [{ index: 0, total: 0, cumulativeTotal: 0 }],
    columns: cols,
    items: rows,
    total: r4(cols.reduce((s, c) => s + c.total, 0)),
    cumulativeTotal: r4(rows.reduce((s, r) => s + r.cumulative, 0)),
    billableTotal: r4(rows.filter((r) => r.billingType === "billable").reduce((s, r) => s + r.total, 0)),
    nonBillableTotal: r4(rows.filter((r) => r.billingType === "non-billable").reduce((s, r) => s + r.total, 0)),
    includesNonBillable: rows.some((r) => r.billingType === "non-billable"),
  } satisfies GrnSummary;
}

/** One saved GRN's summary — its own parts (or legacy days), cumulative across parts in sequence order. */
export async function getSavedGrnSummary(grn: { project: unknown; sequence: number; days: string[]; lots?: string[]; parts?: Array<{ lots: string[] }> }) {
  const projectId = String((grn.project as { _id?: unknown })?._id ?? grn.project);
  if (grn.parts?.length) return getGrnSummary(projectId, { parts: grn.parts.map((p) => p.lots) });
  if (grn.lots?.length) {
    // Transitional flat-lots GRN: one part; earlier legacy GRNs still count cumulatively by day.
    const earlier = await Grn.find({ project: projectId, sequence: { $lt: grn.sequence } }).select("days lots").lean<{ days: string[]; lots?: string[] }[]>();
    const cumDays = earlier.filter((g) => !g.lots?.length).flatMap((g) => g.days);
    return getGrnSummary(projectId, { parts: [grn.lots], cumulativeDays: cumDays.length ? cumDays : undefined });
  }
  const upTo = await Grn.find({ project: projectId, sequence: { $lte: grn.sequence } }).select("days lots").lean<{ days: string[]; lots?: string[] }[]>();
  return getGrnSummary(projectId, { days: grn.days, cumulativeDays: upTo.flatMap((g) => g.days) });
}

/** The parts a GRN covers: stored parts, or one implicit part from its flat lots / legacy days. */
export function grnPartsOf(grn: { days: string[]; lots?: string[]; parts?: Array<{ lots: string[] }> }, allLots: GrnLot[]): string[][] {
  if (grn.parts?.length) return grn.parts.map((p) => p.lots);
  if (grn.lots?.length) return [grn.lots];
  const daySet = new Set(grn.days);
  return [allLots.filter((l) => daySet.has(l.day)).map((l) => l.key)];
}

/** "TOTAL QTY FROM 1ST GRN" / "…1ST & 2ND GRN" / "…1ST, 2ND & 3RD GRN" by sequence. */
export function cumulativeGrnHeader(sequence: number): string {
  if (sequence <= 1) return "TOTAL QTY FROM 1ST GRN";
  const ords = Array.from({ length: sequence }, (_, i) => ordinal(i + 1).toUpperCase());
  return `TOTAL QTY FROM ${ords.slice(0, -1).join(", ")} & ${ords[ords.length - 1]} GRN`;
}

const TITLE_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FFA9D08E" } };
const HEADER_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FF8EA9DB" } };
const TOTAL_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
const THIN: Partial<ExcelJS.Borders> = {
  top: { style: "thin" },
  left: { style: "thin" },
  bottom: { style: "thin" },
  right: { style: "thin" },
};
const FONT = { name: "Bookman Old Style", bold: true, size: 11 };

type BillingFilter = "all" | "billable" | "non-billable";

/**
 * Lays out one GRN sheet. `filter` picks which materials appear on it:
 * "all" keeps the original billable/non-billable sectioned layout (with both
 * subtotals); "billable"/"non-billable" restrict the sheet to just that kind,
 * with no section header and a single grand total.
 */
function buildGrnSheet(
  workbook: ExcelJS.Workbook,
  sheetName: string,
  summary: GrnSummary,
  grn: { grnNo: string; sequence: number } | undefined,
  filter: BillingFilter
) {
  const { project } = summary;
  const items = filter === "all" ? summary.items : summary.items.filter((it) => it.billingType === filter);

  type Seg =
    | { type: "challan"; col: GrnColumn }
    | { type: "this"; part: number }
    | { type: "cum"; part: number };

  // Parts for this view: in a billing-filtered sheet a part (and any challan
  // column) with none of that billing kind's goods disappears entirely — the
  // other kind's challans never show up.
  const visibleParts: Array<{ index: number; cols: GrnColumn[] }> = [];
  for (const part of summary.parts) {
    let cols = summary.columns.filter((c) => c.part === part.index);
    if (filter !== "all") {
      cols = cols.filter((c) => items.some((it) => it.byColumn[c.key] !== undefined));
      if (!cols.length) continue;
    }
    visibleParts.push({ index: part.index, cols });
  }

  const segments: Seg[] = [];
  for (const vp of visibleParts) {
    for (const col of vp.cols) segments.push({ type: "challan", col });
    segments.push({ type: "this", part: vp.index });
    if (grn) segments.push({ type: "cum", part: vp.index });
  }

  const sheet = workbook.addWorksheet(sheetName, {
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    views: [{ state: "frozen", xSplit: 2, ySplit: 5 }],
  });

  // Columns: Sr | Description | Units | per part: challan columns + This-GRN total + Cumulative
  const firstQty = 4;
  const lastCol = firstQty + segments.length - 1;
  const segCol = (i: number) => firstQty + i;
  const isTotalSeg = (seg: Seg) => seg.type !== "challan";
  sheet.getColumn(1).width = 7;
  sheet.getColumn(2).width = 48;
  sheet.getColumn(3).width = 11;
  segments.forEach((_, i) => {
    sheet.getColumn(segCol(i)).width = 18;
  });

  const styleCell = (cell: ExcelJS.Cell, fill?: ExcelJS.FillPattern, align: "left" | "center" = "center") => {
    cell.font = FONT;
    cell.border = THIN;
    cell.alignment = { vertical: "middle", horizontal: align, wrapText: true };
    if (fill) cell.fill = fill;
  };

  const SECTION_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9E1F2" } };

  const titleSuffix =
    filter === "billable" ? " — BILLABLE ONLY" : filter === "non-billable" ? " — NON-BILLABLE ONLY" : "";

  // Row 1: title
  sheet.mergeCells(1, 1, 1, lastCol);
  const title = sheet.getCell(1, 1);
  title.value =
    (grn ? `${grn.grnNo} — ${ordinal(grn.sequence).toUpperCase()} GRN — QUANTITY RECEIVED` : "GRN — QUANTITY RECEIVED") + titleSuffix;
  styleCell(title);
  title.font = { ...FONT, size: 14 };
  sheet.getRow(1).height = 24;

  // Row 2: project band
  sheet.mergeCells(2, 1, 2, lastCol);
  const band = sheet.getCell(2, 1);
  band.value = [
    `${project.projectId} · ${project.name}`,
    project.customer?.companyName,
    project.location,
    `Generated ${showDate(dayOf(new Date()))}`,
  ]
    .filter(Boolean)
    .join("   |   ");
  styleCell(band, TITLE_FILL);
  sheet.getRow(2).height = 22;

  // Row 3: group headers (one block per part)
  sheet.mergeCells(3, 1, 3, 2);
  sheet.getCell(3, 1).value = "MATERIAL DESCRIPTION";
  sheet.getCell(3, 3).value = "UNITS";
  let segIdx = 0;
  for (const vp of visibleParts) {
    const challanStart = segIdx;
    segIdx += vp.cols.length;
    if (vp.cols.length > 1) sheet.mergeCells(3, segCol(challanStart), 3, segCol(challanStart + vp.cols.length - 1));
    sheet.getCell(3, segCol(challanStart)).value = grn
      ? `THIS QTY · ${ordinal(vp.index + 1).toUpperCase()} GRN`
      : "QTY RECEIVED PER CHALLAN";
    sheet.mergeCells(3, segCol(segIdx), 5, segCol(segIdx));
    sheet.getCell(3, segCol(segIdx)).value = grn ? `${ordinal(vp.index + 1).toUpperCase()} GRN TOTAL` : "TOTAL QTY RECEIVED";
    segIdx++;
    if (grn) {
      sheet.mergeCells(3, segCol(segIdx), 5, segCol(segIdx));
      sheet.getCell(3, segCol(segIdx)).value = cumulativeGrnHeader(vp.index + 1);
      segIdx++;
    }
  }
  for (let c = 1; c <= lastCol; c++) {
    const seg = segments[c - firstQty];
    styleCell(sheet.getCell(3, c), seg && isTotalSeg(seg) ? TOTAL_FILL : HEADER_FILL);
  }

  // Rows 4–5: challan numbers and dates
  sheet.getCell(4, 2).value = "Challan No :";
  sheet.getCell(5, 1).value = "Sr. No.";
  sheet.getCell(5, 2).value = "Challan Date :";
  segments.forEach((seg, i) => {
    if (seg.type !== "challan") return;
    sheet.getCell(4, segCol(i)).value = seg.col.challanNo ?? "—";
    sheet.getCell(5, segCol(i)).value = showDate(seg.col.day);
  });
  for (const r of [4, 5])
    for (let c = 1; c <= lastCol; c++) styleCell(sheet.getCell(r, c), undefined, c === 2 ? "left" : "center");
  sheet.getRow(5).height = 22;

  const partKeys = (part: number) => visibleParts.find((vp) => vp.index === part)?.cols.map((c) => c.key) ?? [];
  const itemPartTotal = (it: GrnItem, part: number) => partKeys(part).reduce((s, k) => s + (it.byColumn[k] ?? 0), 0);
  /** Pieces over a set of columns, only when every one of them that has goods has a count. */
  const itemPieces = (it: GrnItem, keys: string[]) => {
    const used = keys.filter((k) => it.byColumn[k] !== undefined);
    if (!used.length || used.some((k) => it.piecesByColumn[k] === undefined)) return undefined;
    return used.reduce((s, k) => s + it.piecesByColumn[k], 0);
  };
  // The cell stays a number so it can still be added up; only how it looks carries the count.
  const showPieces = (cell: ExcelJS.Cell, pieces?: number) => {
    if (pieces) cell.numFmt = `${Number.isInteger(cell.value) ? "0" : "0.00##"}" (${pieces} pc)"`;
  };
  const itemPartCum = (it: GrnItem, part: number) => it.cumulativeByPart[String(part)] ?? 0;

  // Material rows. The combined sheet groups into a billable and a non-billable
  // section; a single-kind sheet has only one kind of row, so no section header.
  let seq = 0;
  let currentType: string | null = null;
  for (const item of items) {
    if (filter === "all" && item.billingType !== currentType) {
      currentType = item.billingType;
      const header = sheet.addRow([]);
      sheet.mergeCells(header.number, 1, header.number, lastCol);
      header.getCell(1).value = currentType === "billable"
        ? "A. BILLABLE MATERIALS"
        : "B. NON-BILLABLE MATERIALS — FREE OF CHARGE (no rates apply)";
      styleCell(header.getCell(1), SECTION_FILL, "left");
      header.height = 20;
    }
    seq++;
    const r = sheet.addRow([seq, item.description, item.unit]);
    segments.forEach((seg, i) => {
      const cell = r.getCell(segCol(i));
      if (seg.type === "challan") {
        const q = item.byColumn[seg.col.key];
        if (q) {
          cell.value = q;
          showPieces(cell, itemPieces(item, [seg.col.key]));
        }
      } else if (seg.type === "this") {
        cell.value = itemPartTotal(item, seg.part);
        showPieces(cell, itemPieces(item, partKeys(seg.part)));
      } else {
        cell.value = itemPartCum(item, seg.part);
      }
    });
    for (let c = 1; c <= lastCol; c++) {
      const seg = segments[c - firstQty];
      styleCell(r.getCell(c), seg && isTotalSeg(seg) ? TOTAL_FILL : undefined, c === 2 ? "left" : "center");
    }
    r.height = 30;
  }

  const grandTotal = items.reduce((s, it) => s + it.total, 0);
  const grandCumulative = items.reduce((s, it) => s + it.cumulative, 0);

  if (items.length === 0) {
    const r = sheet.addRow([]);
    sheet.mergeCells(r.number, 1, r.number, lastCol);
    r.getCell(1).value =
      filter === "all"
        ? "No material has been received at site for this project yet."
        : `No ${filter} material has been received at site for this project yet.`;
    styleCell(r.getCell(1));
    r.getCell(1).font = { ...FONT, bold: false, italic: true };
  } else if (filter === "all") {
    const addSubtotal = (label: string, type: "billable" | "non-billable") => {
      const rows = items.filter((it) => it.billingType === type);
      if (rows.length === 0) return;
      const r = sheet.addRow(["", label, ""]);
      segments.forEach((seg, i) => {
        const cell = r.getCell(segCol(i));
        if (seg.type === "challan") cell.value = rows.reduce((s, it) => s + (it.byColumn[seg.col.key] ?? 0), 0);
        else if (seg.type === "this") cell.value = rows.reduce((s, it) => s + itemPartTotal(it, seg.part), 0);
        else cell.value = rows.reduce((s, it) => s + itemPartCum(it, seg.part), 0);
      });
      for (let c = 1; c <= lastCol; c++) styleCell(r.getCell(c), TOTAL_FILL, c === 2 ? "left" : "center");
    };
    addSubtotal("SUBTOTAL — BILLABLE MATERIALS", "billable");
    addSubtotal("SUBTOTAL — NON-BILLABLE (FREE)", "non-billable");
  }

  // Grand total — quantities only
  const totals = sheet.addRow([
    "",
    filter === "all" ? "TOTAL MATERIAL RECEIVED" : `TOTAL ${filter.toUpperCase()} MATERIAL RECEIVED`,
    "",
  ]);
  segments.forEach((seg, i) => {
    const cell = totals.getCell(segCol(i));
    if (seg.type === "challan") {
      cell.value = filter === "all" ? seg.col.total : items.reduce((s, it) => s + (it.byColumn[seg.col.key] ?? 0), 0);
    } else if (seg.type === "this") {
      cell.value = filter === "all"
        ? (summary.parts.find((p) => p.index === seg.part)?.total ?? 0)
        : items.reduce((s, it) => s + itemPartTotal(it, seg.part), 0);
    } else {
      cell.value = filter === "all"
        ? (summary.parts.find((p) => p.index === seg.part)?.cumulativeTotal ?? 0)
        : items.reduce((s, it) => s + itemPartCum(it, seg.part), 0);
    }
  });
  void grandTotal;
  void grandCumulative;
  for (let c = 1; c <= lastCol; c++) {
    const seg = segments[c - firstQty];
    styleCell(totals.getCell(c), seg && isTotalSeg(seg) ? TOTAL_FILL : HEADER_FILL, c === 2 ? "left" : "center");
  }
}

/**
 * The quantity-only GRN workbook: every material received at site, split into a
 * billable and a non-billable section. No rate or amount columns anywhere — a
 * GRN confirms what physically arrived, not what it cost.
 * Pass `grn` for a saved GRN — its number goes in the title and a "total from
 * 1st GRN" column is added; leave it out for the project-wide summary.
 *
 * Three sheets: "GRN" (billable + non-billable together), "Billable" and
 * "Non-Billable" (each restricted to its own kind), so the client can hand
 * out just the page they need.
 */
export async function buildGrnExcel(
  summary: GrnSummary,
  grn?: { grnNo: string; sequence: number },
  filter?: BillingFilter,
) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DIPL Hypercustomi software";
  workbook.created = new Date();

  if (filter && filter !== "all") {
    buildGrnSheet(workbook, filter === "billable" ? "Billable" : "Non-Billable", summary, grn, filter);
  } else {
    buildGrnSheet(workbook, "GRN", summary, grn, "all");
    buildGrnSheet(workbook, "Billable", summary, grn, "billable");
    buildGrnSheet(workbook, "Non-Billable", summary, grn, "non-billable");
  }

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const fileName = `${grn ? grn.grnNo : summary.project.projectId + "-GRN"}.xlsx`.replace(/[^\w.-]+/g, "-");
  return { buffer, fileName };
}
