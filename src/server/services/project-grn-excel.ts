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
 * one column per dispatch day (labelled with that day's challan number when one
 * has been generated), one row per material, totals across and down.
 *
 * Only "delivered" dispatches count toward what the site has received, and
 * "returned" logs (stock transferred out of this project to another project or
 * back to inventory) count against it — so an item that was received and later
 * moved out shows its quantity decreased, as a minus in the day it left.
 * It is read live every time, so it always matches the current data.
 */

export interface GrnColumn {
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
  byDay: Record<string, number>;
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
 * The summary for one project. `days` limits the columns to those dispatch days
 * (a single GRN); left out, every delivered day is included. `cumulativeDays`
 * is what the "total from 1st GRN" column adds up — it defaults to `days`.
 */
export async function getGrnSummary(projectId: string, opts: { days?: string[]; cumulativeDays?: string[] } = {}) {
  const project = await Project.findById(projectId)
    .select("projectId name location customer")
    .populate("customer", "companyName")
    .lean<GrnSummary["project"]>();
  if (!project) return null;

  const [lines, returnLines, challans, transferChallans] = await Promise.all([
    ProjectSiteLog.find({ project: projectId, type: "dispatch", deliveryStatus: "delivered" })
      .populate("material", "name size make unit category")
      .select("material productId quantity date note billingType referenceNo complimentary deliveryReceipt stockTransferNo")
      .sort({ date: 1, _id: 1 })
      .lean<ReceivedLine[]>(),
    // Stock moved OUT of this project (transferred to another project or back
    // to inventory) — written as "returned" logs by the transfer flow.
    ProjectSiteLog.find({ project: projectId, type: "returned" })
      .populate("material", "name size make unit category")
      .select("material productId quantity date note billingType referenceNo complimentary stockTransferNo")
      .sort({ date: 1, _id: 1 })
      .lean<ReceivedLine[]>(),
    Challan.find({ project: projectId }).select("challanNo dispatchDate stockTransferNo").lean<{ challanNo: string; dispatchDate: string; stockTransferNo?: string }[]>(),
    Challan.find({ project: projectId, stockTransferNo: { $exists: true } }).select("challanNo stockTransferNo").lean<{ challanNo: string; stockTransferNo: string }[]>(),
  ]);
  const challanByDay = new Map(challans.map((c) => [c.dispatchDate, c.challanNo]));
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

  const supplierChallansByDay = new Map<string, string[]>();
  for (const l of lines) {
    const day = dayOf(l.date);
    const dayList = supplierChallansByDay.get(day) ?? [];

    // Transfer challan: exact one-to-one via stockTransferNo
    if (l.stockTransferNo) {
      const c = transferChallanByTransferNo.get(l.stockTransferNo);
      if (c && !dayList.includes(c)) dayList.push(c);
      supplierChallansByDay.set(day, dayList);
      continue;
    }

    if (l.deliveryReceipt) {
      // This lot knows exactly which delivery/invoice it came on.
      const c = receiptChallanById.get(String(l.deliveryReceipt));
      if (c && !dayList.includes(c)) dayList.push(c);
      supplierChallansByDay.set(day, dayList);
      continue;
    }
    // Older dispatches without a receipt link: attach any challan on the PO (previous behaviour).
    if (!l.referenceNo) continue;
    const list = challansByOrderNo.get(l.referenceNo);
    if (!list?.length) continue;
    for (const c of list) if (!dayList.includes(c)) dayList.push(c);
    supplierChallansByDay.set(day, dayList);
  }

  const inThis = opts.days ? new Set(opts.days) : null;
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
      byDay: {},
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
    if (!inCumulative || inCumulative.has(day)) {
      const k = `${materialId}|${billingType}`;
      cumulative.set(k, (cumulative.get(k) ?? 0) + l.quantity);
    }
    if (inThis && !inThis.has(day)) continue;

    const generatedChallan = challanByDay.get(day) ?? null;
    const supplierChallan = (supplierChallansByDay.get(day) ?? []).join(" / ") || null;
    // Deduplicate: if both are the same (e.g., transfer challan picked up twice), keep one
    const uniqueChallans = [generatedChallan, supplierChallan].filter(Boolean);
    const deduped = [...new Set(uniqueChallans)];
    const col = columns.get(day) ?? {
      day,
      challanNo: deduped.join(" / ") || null,
      total: 0,
    };
    col.total += l.quantity;
    columns.set(day, col);

    const item = ensureItem(l, material, billingType);
    item.byDay[day] = (item.byDay[day] ?? 0) + l.quantity;
    item.total += l.quantity;
    if (l.referenceNo) item.remarks.add(l.referenceNo);
    if (l.note) item.remarks.add(l.note);
  }

  // Transfers out of this project: subtract, day by day, so the item's received
  // quantity decreases and the minus is visible on the day it left.
  const returnOnlyDays = new Set<string>();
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

    if (inScope(day, inCumulative, cumulativeRange)) {
      const k = `${materialId}|${billingType}`;
      cumulative.set(k, (cumulative.get(k) ?? 0) - l.quantity);
    }
    if (!inScope(day, inThis, thisRange)) continue;

    let col = columns.get(day);
    if (!col) {
      col = { day, challanNo: l.stockTransferNo ?? l.referenceNo ?? null, total: 0 };
      columns.set(day, col);
      returnOnlyDays.add(day);
    } else if (returnOnlyDays.has(day)) {
      const label = l.stockTransferNo ?? l.referenceNo;
      if (label && !(col.challanNo ?? "").includes(label)) col.challanNo = col.challanNo ? `${col.challanNo} / ${label}` : label;
    }
    col.total -= l.quantity;

    const item = ensureItem(l, material, billingType);
    item.byDay[day] = (item.byDay[day] ?? 0) - l.quantity;
    item.total -= l.quantity;
    if (l.referenceNo) item.remarks.add(l.referenceNo);
    if (l.note) item.remarks.add(l.note);
  }

  const rows: GrnItem[] = [...items.values()]
    .map(({ remarks, ...item }) => ({
      ...item,
      byDay: Object.fromEntries(Object.entries(item.byDay).map(([d, q]) => [d, r4(q)])),
      total: r4(item.total),
      cumulative: r4(cumulative.get(`${item.materialId}|${item.billingType}`) ?? item.total),
      remark: [...remarks].join(" / "),
    }))
    .sort((a, b) =>
      a.billingType.localeCompare(b.billingType) ||
      a.category.localeCompare(b.category) ||
      a.description.localeCompare(b.description));
  const cols = [...columns.values()].sort((a, b) => a.day.localeCompare(b.day)).map((c) => ({ ...c, total: r4(c.total) }));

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

/** One saved GRN's summary — its own days, with the running total over this and every earlier GRN. */
export async function getSavedGrnSummary(grn: { project: unknown; sequence: number; days: string[] }) {
  const projectId = String((grn.project as { _id?: unknown })?._id ?? grn.project);
  const upTo = await Grn.find({ project: projectId, sequence: { $lte: grn.sequence } }).select("days").lean<{ days: string[] }[]>();
  return getGrnSummary(projectId, { days: grn.days, cumulativeDays: upTo.flatMap((g) => g.days) });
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

  // Columns: Sr | Description | Units | one per challan | Total received | [Total from 1st GRN] | Remark
  const firstQty = 4;
  const totalCol = firstQty + cols.length;
  const cumulativeCol = grn ? totalCol + 1 : 0;
  const remarkCol = (grn ? cumulativeCol : totalCol) + 1;
  const isTotalCol = (c: number) => c === totalCol || c === cumulativeCol;
  sheet.getColumn(1).width = 7;
  sheet.getColumn(2).width = 48;
  sheet.getColumn(3).width = 11;
  for (let i = 0; i < cols.length; i++) sheet.getColumn(firstQty + i).width = 14;
  sheet.getColumn(totalCol).width = 16;
  if (grn) sheet.getColumn(cumulativeCol).width = 16;
  sheet.getColumn(remarkCol).width = 34;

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
  sheet.mergeCells(1, 1, 1, remarkCol);
  const title = sheet.getCell(1, 1);
  title.value =
    (grn ? `${grn.grnNo} — ${ordinal(grn.sequence).toUpperCase()} GRN — QUANTITY RECEIVED` : "GRN — QUANTITY RECEIVED") + titleSuffix;
  styleCell(title);
  title.font = { ...FONT, size: 14 };
  sheet.getRow(1).height = 24;

  // Row 2: project band
  sheet.mergeCells(2, 1, 2, remarkCol);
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
    sheet.getCell(3, cumulativeCol).value = "TOTAL QTY FROM 1ST GRN";
  }
  sheet.mergeCells(3, remarkCol, 5, remarkCol);
  sheet.getCell(3, remarkCol).value = "REFERENCE / REMARK";
  for (let c = 1; c <= remarkCol; c++) styleCell(sheet.getCell(3, c), isTotalCol(c) ? TOTAL_FILL : HEADER_FILL);

  // Rows 4–5: challan numbers and dates
  sheet.getCell(4, 2).value = "Challan No :";
  sheet.getCell(5, 1).value = "Sr. No.";
  sheet.getCell(5, 2).value = "Challan Date :";
  cols.forEach((col, i) => {
    sheet.getCell(4, firstQty + i).value = col.challanNo ?? "—";
    sheet.getCell(5, firstQty + i).value = showDate(col.day);
  });
  for (const r of [4, 5])
    for (let c = 1; c <= remarkCol; c++) styleCell(sheet.getCell(r, c), undefined, c === 2 ? "left" : "center");
  sheet.getRow(5).height = 22;

  // Material rows. The combined sheet groups into a billable and a non-billable
  // section; a single-kind sheet has only one kind of row, so no section header.
  let seq = 0;
  let currentType: string | null = null;
  for (const item of items) {
    if (filter === "all" && item.billingType !== currentType) {
      currentType = item.billingType;
      const header = sheet.addRow([]);
      sheet.mergeCells(header.number, 1, header.number, remarkCol);
      header.getCell(1).value = currentType === "billable"
        ? "A. BILLABLE MATERIALS"
        : "B. NON-BILLABLE MATERIALS — FREE OF CHARGE (no rates apply)";
      styleCell(header.getCell(1), SECTION_FILL, "left");
      header.height = 20;
    }
    seq++;
    const r = sheet.addRow([seq, item.description, item.unit]);
    cols.forEach((col, i) => {
      const q = item.byDay[col.day];
      if (q) r.getCell(firstQty + i).value = q;
    });
    r.getCell(totalCol).value = item.total;
    if (grn) r.getCell(cumulativeCol).value = item.cumulative;
    r.getCell(remarkCol).value = item.remark;
    for (let c = 1; c <= remarkCol; c++) {
      styleCell(r.getCell(c), isTotalCol(c) ? TOTAL_FILL : undefined, c === 2 ? "left" : "center");
      if (c === remarkCol) r.getCell(c).font = { ...FONT, size: 9 };
    }
    r.height = 30;
  }

  const byDayTotal = (col: GrnColumn) => items.reduce((s, it) => s + (it.byDay[col.day] ?? 0), 0);
  const grandTotal = items.reduce((s, it) => s + it.total, 0);
  const grandCumulative = items.reduce((s, it) => s + it.cumulative, 0);

  if (items.length === 0) {
    const r = sheet.addRow([]);
    sheet.mergeCells(r.number, 1, r.number, remarkCol);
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
      cols.forEach((col, i) => (r.getCell(firstQty + i).value = rows.reduce((s, it) => s + (it.byDay[col.day] ?? 0), 0)));
      r.getCell(totalCol).value = rows.reduce((s, it) => s + it.total, 0);
      if (grn) r.getCell(cumulativeCol).value = rows.reduce((s, it) => s + it.cumulative, 0);
      for (let c = 1; c <= remarkCol; c++) styleCell(r.getCell(c), TOTAL_FILL, c === 2 ? "left" : "center");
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
  cols.forEach((col, i) => (totals.getCell(firstQty + i).value = filter === "all" ? col.total : byDayTotal(col)));
  totals.getCell(totalCol).value = filter === "all" ? summary.total : grandTotal;
  if (grn) totals.getCell(cumulativeCol).value = filter === "all" ? summary.cumulativeTotal : grandCumulative;
  totals.getCell(remarkCol).value =
    filter === "all" ? `Billable ${summary.billableTotal} · Non-billable ${summary.nonBillableTotal}` : "";
  for (let c = 1; c <= remarkCol; c++) {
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
