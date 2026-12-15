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
  day: string; // yyyy-mm-dd (UTC)
  challanNo: string | null;
  total: number;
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
  total: number;
  cumulative: number; // received from the 1st GRN up to this one
  remark: string;
}

export interface GrnSummary {
  project: { _id: string; projectId: string; name: string; location?: string; customer?: { companyName: string } };
  columns: GrnColumn[];
  items: GrnItem[];
  total: number;
  cumulativeTotal: number;
  billableTotal: number;
  nonBillableTotal: number;
  includesNonBillable: boolean;
}

interface ReceivedLine {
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
      .select("material productId quantity date note billingType referenceNo complimentary deliveryReceipt stockTransferNo source")
      .sort({ date: 1, _id: 1 })
      .lean<ReceivedLine[]>(),
    // Stock moved OUT of this project (transferred to another project or back
    // to inventory) — written as "returned" logs by the transfer flow.
    ProjectSiteLog.find({ project: projectId, type: "returned" })
      .populate("material", "name size make unit category")
      .select("material productId quantity date note billingType referenceNo complimentary stockTransferNo source")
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
  opts: { days?: string[]; cumulativeDays?: string[]; lots?: string[] | null; cumulativeLots?: string[] | null } = {},
) {
  const project = await Project.findById(projectId)
    .select("projectId name location customer")
    .populate("customer", "companyName")
    .lean<GrnSummary["project"]>();
  if (!project) return null;

  const { lines, returnLines, columnFor } = await grnContext(projectId);

  const inThis = opts.days ? new Set(opts.days) : null;
  const inThisLots = opts.lots ? new Set(opts.lots) : null;
  const inCumLots = opts.cumulativeLots ? new Set(opts.cumulativeLots) : null;
  const inCumulative = opts.cumulativeDays ? new Set(opts.cumulativeDays) : inThis;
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
      total: 0,
      cumulative: 0,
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
    const cumIncluded =
      (inCumLots?.has(columnKey) ?? false) || (inCumulative ? inScope(day, inCumulative, cumulativeRange) : !inCumLots);
    if (cumIncluded) {
      const k = `${materialId}|${billingType}`;
      cumulative.set(k, (cumulative.get(k) ?? 0) + l.quantity);
    }
    // Rows cover the cumulative scope too (like the RA-bill layout: GRN-2 still
    // lists GRN-1-only materials, blank in this GRN's columns, with cumulative qty).
    const item = cumIncluded || (inThisLots ? inThisLots.has(columnKey) : !inThis || inThis.has(day)) ? ensureItem(l, material, billingType) : null;
    if (!item || (inThisLots ? !inThisLots.has(columnKey) : inThis && !inThis.has(day))) continue;
    const col = columns.get(columnKey) ?? {
      key: columnKey,
      day,
      challanNo: label,
      total: 0,
    };
    col.total += l.quantity;
    columns.set(columnKey, col);

    item.byColumn[columnKey] = (item.byColumn[columnKey] ?? 0) + l.quantity;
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
    const cumIncluded =
      (inCumLots?.has(columnKey) ?? false) || (inCumulative ? inScope(day, inCumulative, cumulativeRange) : !inCumLots);
    if (cumIncluded) {
      const k = `${materialId}|${billingType}`;
      cumulative.set(k, (cumulative.get(k) ?? 0) - l.quantity);
    }
    const item = cumIncluded || (inThisLots ? inThisLots.has(columnKey) : inScope(day, inThis, thisRange)) ? ensureItem(l, material, billingType) : null;
    if (!item || (inThisLots ? !inThisLots.has(columnKey) : !inScope(day, inThis, thisRange))) continue;
    const col = columns.get(columnKey) ?? {
      key: columnKey,
      day,
      challanNo: label ?? l.stockTransferNo ?? l.referenceNo ?? null,
      total: 0,
    };
    col.total -= l.quantity;
    columns.set(columnKey, col);

    item.byColumn[columnKey] = (item.byColumn[columnKey] ?? 0) - l.quantity;
    item.total -= l.quantity;
    if (l.referenceNo) item.remarks.add(l.referenceNo);
    if (l.note) item.remarks.add(l.note);
  }

  const rows: GrnItem[] = [...items.values()]
    .map(({ remarks, ...item }) => ({
      ...item,
      byColumn: Object.fromEntries(Object.entries(item.byColumn).map(([k, q]) => [k, r4(q)])),
      total: r4(item.total),
      cumulative: r4(cumulative.get(`${item.materialId}|${item.billingType}`) ?? item.total),
      remark: [...remarks].join(" / "),
    }))
    .sort((a, b) =>
      a.billingType.localeCompare(b.billingType) ||
      a.category.localeCompare(b.category) ||
      a.description.localeCompare(b.description));
  const cols = [...columns.values()]
    .sort((a, b) => a.day.localeCompare(b.day) || (a.challanNo ?? "").localeCompare(b.challanNo ?? "") || a.key.localeCompare(b.key))
    .map((c) => ({ ...c, total: r4(c.total) }));

  return {
    project: { ...project, _id: String(project._id) },
    columns: cols,
    items: rows,
    total: r4(cols.reduce((s, c) => s + c.total, 0)),
    cumulativeTotal: r4(rows.reduce((s, r) => s + r.cumulative, 0)),
    billableTotal: r4(rows.filter((r) => r.billingType === "billable").reduce((s, r) => s + r.total, 0)),
    nonBillableTotal: r4(rows.filter((r) => r.billingType === "non-billable").reduce((s, r) => s + r.total, 0)),
    includesNonBillable: rows.some((r) => r.billingType === "non-billable"),
  } satisfies GrnSummary;
}

/** One saved GRN's summary — its own lots (or legacy days), with the running total over this and every earlier GRN. */
export async function getSavedGrnSummary(grn: { project: unknown; sequence: number; days: string[]; lots?: string[] }) {
  const projectId = String((grn.project as { _id?: unknown })?._id ?? grn.project);
  const upTo = await Grn.find({ project: projectId, sequence: { $lte: grn.sequence } }).select("days lots").lean<{ days: string[]; lots?: string[] }[]>();
  const hasLots = (g: { lots?: string[] }) => Array.isArray(g.lots) && g.lots.length > 0;
  return getGrnSummary(projectId, {
    lots: hasLots(grn) ? grn.lots : null,
    days: hasLots(grn) ? undefined : grn.days,
    cumulativeLots: [...new Set(upTo.filter(hasLots).flatMap((g) => g.lots ?? []))],
    cumulativeDays: upTo.filter((g) => !hasLots(g)).flatMap((g) => g.days),
  });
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
  const { project, columns: cols } = summary;
  const items = filter === "all" ? summary.items : summary.items.filter((it) => it.billingType === filter);

  const sheet = workbook.addWorksheet(sheetName, {
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    views: [{ state: "frozen", xSplit: 2, ySplit: 5 }],
  });

  // Columns: Sr | Description | Units | one per challan | Total received | [Total from 1st GRN]
  const firstQty = 4;
  const totalCol = firstQty + cols.length;
  const cumulativeCol = grn ? totalCol + 1 : 0;
  const lastCol = grn ? cumulativeCol : totalCol;
  const isTotalCol = (c: number) => c === totalCol || c === cumulativeCol;
  sheet.getColumn(1).width = 7;
  sheet.getColumn(2).width = 48;
  sheet.getColumn(3).width = 11;
  for (let i = 0; i < cols.length; i++) sheet.getColumn(firstQty + i).width = 14;
  sheet.getColumn(totalCol).width = 16;
  if (grn) sheet.getColumn(cumulativeCol).width = 16;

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

  // Row 3: group headers
  sheet.mergeCells(3, 1, 3, 2);
  sheet.getCell(3, 1).value = "MATERIAL DESCRIPTION";
  sheet.getCell(3, 3).value = "UNITS";
  if (cols.length > 0) {
    if (cols.length > 1) sheet.mergeCells(3, firstQty, 3, totalCol - 1);
    sheet.getCell(3, firstQty).value = grn ? `THIS QTY · ${ordinal(grn.sequence).toUpperCase()} GRN` : "QTY RECEIVED PER CHALLAN";
  }
  sheet.mergeCells(3, totalCol, 5, totalCol);
  sheet.getCell(3, totalCol).value = "TOTAL QTY RECEIVED";
  if (grn) {
    sheet.mergeCells(3, cumulativeCol, 5, cumulativeCol);
    sheet.getCell(3, cumulativeCol).value = cumulativeGrnHeader(grn.sequence);
  }
  for (let c = 1; c <= lastCol; c++) styleCell(sheet.getCell(3, c), isTotalCol(c) ? TOTAL_FILL : HEADER_FILL);

  // Rows 4–5: challan numbers and dates
  sheet.getCell(4, 2).value = "Challan No :";
  sheet.getCell(5, 1).value = "Sr. No.";
  sheet.getCell(5, 2).value = "Challan Date :";
  cols.forEach((col, i) => {
    sheet.getCell(4, firstQty + i).value = col.challanNo ?? "—";
    sheet.getCell(5, firstQty + i).value = showDate(col.day);
  });
  for (const r of [4, 5])
    for (let c = 1; c <= lastCol; c++) styleCell(sheet.getCell(r, c), undefined, c === 2 ? "left" : "center");
  sheet.getRow(5).height = 22;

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
    cols.forEach((col, i) => {
      const q = item.byColumn[col.key];
      if (q) r.getCell(firstQty + i).value = q;
    });
    r.getCell(totalCol).value = item.total;
    if (grn) r.getCell(cumulativeCol).value = item.cumulative;
    for (let c = 1; c <= lastCol; c++) {
      styleCell(r.getCell(c), isTotalCol(c) ? TOTAL_FILL : undefined, c === 2 ? "left" : "center");
    }
    r.height = 30;
  }

  const byColumnTotal = (col: GrnColumn) => items.reduce((s, it) => s + (it.byColumn[col.key] ?? 0), 0);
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
      cols.forEach((col, i) => (r.getCell(firstQty + i).value = rows.reduce((s, it) => s + (it.byColumn[col.key] ?? 0), 0)));
      r.getCell(totalCol).value = rows.reduce((s, it) => s + it.total, 0);
      if (grn) r.getCell(cumulativeCol).value = rows.reduce((s, it) => s + it.cumulative, 0);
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
  cols.forEach((col, i) => (totals.getCell(firstQty + i).value = filter === "all" ? col.total : byColumnTotal(col)));
  totals.getCell(totalCol).value = filter === "all" ? summary.total : grandTotal;
  if (grn) totals.getCell(cumulativeCol).value = filter === "all" ? summary.cumulativeTotal : grandCumulative;
  for (let c = 1; c <= lastCol; c++) {
    styleCell(totals.getCell(c), isTotalCol(c) ? TOTAL_FILL : HEADER_FILL, c === 2 ? "left" : "center");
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
