import ExcelJS from "exceljs";
import mongoose from "mongoose";
import { Challan } from "@/server/models/challan";
import { Grn } from "@/server/models/grn";
import { Project } from "@/server/models/project";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { ordinal } from "@/lib/format";
import "@/server/models/material";
import "@/server/models/customer";

/**
 * GRN (goods received note) for a project, laid out as a challan summary:
 * one column per dispatch day (labelled with that day's challan number when one
 * has been generated), one row per material, totals across and down.
 *
 * Only "delivered" dispatches count — that is what the site has actually received.
 * It is read live every time, so it always matches the current data.
 */

export interface GrnColumn {
  day: string; // yyyy-mm-dd (UTC)
  challanNo: string | null;
  total: number;
}

export interface GrnItem {
  materialId: string;
  description: string;
  unit: string;
  category: string;
  byDay: Record<string, number>;
  total: number;
  cumulative: number; // received from the 1st GRN up to this one
  rate: number;       // per-unit price (value ÷ quantity)
  amount: number;     // total value (rate × total qty)
  remark: string;
}

export interface GrnSummary {
  project: { _id: string; projectId: string; name: string; location?: string; customer?: { companyName: string } };
  columns: GrnColumn[];
  items: GrnItem[];
  total: number;
  cumulativeTotal: number;
}

interface ReceivedLine {
  material: { _id: mongoose.Types.ObjectId; name: string; size?: string; make?: string; unit: string; category?: string } | null;
  quantity: number;
  value: number;
  date: Date;
  note?: string;
}

export const dayOf = (d: Date) => new Date(d).toISOString().slice(0, 10);
const showDate = (day: string) => day.split("-").reverse().join("-");

/** Every day this project has had material delivered at site. */
export async function deliveredDays(projectId: string | mongoose.Types.ObjectId) {
  const groups = await ProjectSiteLog.aggregate<{ _id: string }>([
    { $match: { type: "dispatch", deliveryStatus: "delivered", project: new mongoose.Types.ObjectId(String(projectId)), quantity: { $gt: 0 } } },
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

  const [lines, challans] = await Promise.all([
    ProjectSiteLog.find({ project: projectId, type: "dispatch", deliveryStatus: "delivered" })
      .populate("material", "name size make unit category")
      .select("material quantity value date note")
      .sort({ date: 1 })
      .lean<ReceivedLine[]>(),
    Challan.find({ project: projectId }).select("challanNo dispatchDate").lean<{ challanNo: string; dispatchDate: string }[]>(),
  ]);
  const challanByDay = new Map(challans.map((c) => [c.dispatchDate, c.challanNo]));
  const inThis = opts.days ? new Set(opts.days) : null;
  const inCumulative = opts.cumulativeDays ? new Set(opts.cumulativeDays) : inThis;

  const columns = new Map<string, GrnColumn>();
  const items = new Map<string, GrnItem & { remarks: Set<string> }>();
  const cumulative = new Map<string, number>();
  for (const l of lines) {
    if (!l.material || !(l.quantity > 0)) continue;
    const day = dayOf(l.date);
    const key = String(l.material._id);
    if (!inCumulative || inCumulative.has(day)) cumulative.set(key, (cumulative.get(key) ?? 0) + l.quantity);
    if (inThis && !inThis.has(day)) continue;

    const col = columns.get(day) ?? { day, challanNo: challanByDay.get(day) ?? null, total: 0 };
    col.total += l.quantity;
    columns.set(day, col);

    const m = l.material;
    const item = items.get(key) ?? {
      materialId: key,
      description: [...new Set([m.size, m.make, m.name].map((s) => s?.trim()).filter(Boolean))].join(" ").toUpperCase(),
      unit: (m.unit || "Nos").toUpperCase(),
      category: m.category ?? "",
      byDay: {},
      total: 0,
      cumulative: 0,
      rate: 0,
      amount: 0,
      remark: "",
      remarks: new Set<string>(),
    };
    item.byDay[day] = (item.byDay[day] ?? 0) + l.quantity;
    item.total += l.quantity;
    item.amount += l.value ?? 0;
    if (l.note) item.remarks.add(l.note);
    items.set(key, item);
  }

  const rows: GrnItem[] = [...items.values()]
    .map(({ remarks, ...item }) => ({
      ...item,
      cumulative: cumulative.get(item.materialId) ?? item.total,
      rate: item.total > 0 ? item.amount / item.total : 0,
      remark: [...remarks].join(" / "),
    }))
    .sort((a, b) => a.category.localeCompare(b.category) || a.description.localeCompare(b.description));
  const cols = [...columns.values()].sort((a, b) => a.day.localeCompare(b.day));

  return {
    project: { ...project, _id: String(project._id) },
    columns: cols,
    items: rows,
    total: cols.reduce((s, c) => s + c.total, 0),
    cumulativeTotal: rows.reduce((s, r) => s + r.cumulative, 0),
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

/**
 * The challan-summary workbook. Pass `grn` for a saved GRN — its number goes in
 * the title and a "total from 1st GRN" column is added; leave it out for the
 * project-wide summary of everything received.
 */
export async function buildGrnExcel(summary: GrnSummary, grn?: { grnNo: string; sequence: number }) {
  const { project, columns: cols, items } = summary;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DIPL Hypercustomi software";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("GRN", {
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    views: [{ state: "frozen", xSplit: 2, ySplit: 5 }],
  });

  // Columns: Sr | Description | Units | one per challan | Total received | [Total from 1st GRN] | Rate | Amount | Remark
  const firstQty = 4;
  const totalCol = firstQty + cols.length;
  const cumulativeCol = grn ? totalCol + 1 : 0;
  const rateCol = (grn ? cumulativeCol : totalCol) + 1;
  const amountCol = rateCol + 1;
  const remarkCol = amountCol + 1;
  const isTotalCol = (c: number) => c === totalCol || c === cumulativeCol;
  const isPriceCol = (c: number) => c === rateCol || c === amountCol;
  sheet.getColumn(1).width = 7;
  sheet.getColumn(2).width = 48;
  sheet.getColumn(3).width = 11;
  for (let i = 0; i < cols.length; i++) sheet.getColumn(firstQty + i).width = 14;
  sheet.getColumn(totalCol).width = 16;
  if (grn) sheet.getColumn(cumulativeCol).width = 16;
  sheet.getColumn(rateCol).width = 14;
  sheet.getColumn(amountCol).width = 16;
  sheet.getColumn(remarkCol).width = 32;

  const styleCell = (cell: ExcelJS.Cell, fill?: ExcelJS.FillPattern, align: "left" | "center" = "center") => {
    cell.font = FONT;
    cell.border = THIN;
    cell.alignment = { vertical: "middle", horizontal: align, wrapText: true };
    if (fill) cell.fill = fill;
  };

  const PRICE_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9E1F2" } };

  // Row 1: title
  sheet.mergeCells(1, 1, 1, remarkCol);
  const title = sheet.getCell(1, 1);
  title.value = grn ? `${grn.grnNo} — ${ordinal(grn.sequence).toUpperCase()} GRN — CHALLAN SUMMARY` : "GRN — CHALLAN SUMMARY";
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
  sheet.mergeCells(3, rateCol, 5, rateCol);
  sheet.getCell(3, rateCol).value = "RATE (₹)";
  sheet.mergeCells(3, amountCol, 5, amountCol);
  sheet.getCell(3, amountCol).value = "AMOUNT (₹)";
  sheet.mergeCells(3, remarkCol, 5, remarkCol);
  sheet.getCell(3, remarkCol).value = "REMARK";
  for (let c = 1; c <= remarkCol; c++) styleCell(sheet.getCell(3, c), isTotalCol(c) ? TOTAL_FILL : isPriceCol(c) ? PRICE_FILL : HEADER_FILL);

  // Rows 4–5: challan numbers and dates
  sheet.getCell(4, 2).value = "Challan No :";
  sheet.getCell(5, 1).value = "Sr. No.";
  sheet.getCell(5, 2).value = "Challan Date :";
  cols.forEach((col, i) => {
    sheet.getCell(4, firstQty + i).value = col.challanNo ?? "—";
    sheet.getCell(5, firstQty + i).value = showDate(col.day);
  });
  for (const r of [4, 5])
    for (let c = 1; c <= remarkCol; c++) styleCell(sheet.getCell(r, c), isPriceCol(c) ? PRICE_FILL : undefined, c === 2 ? "left" : "center");
  sheet.getRow(5).height = 22;

  // Material rows
  items.forEach((item, idx) => {
    const r = sheet.addRow([idx + 1, item.description, item.unit]);
    cols.forEach((col, i) => {
      const q = item.byDay[col.day];
      if (q) r.getCell(firstQty + i).value = q;
    });
    r.getCell(totalCol).value = item.total;
    if (grn) r.getCell(cumulativeCol).value = item.cumulative;
    r.getCell(rateCol).value = item.rate ? Math.round(item.rate * 100) / 100 : "";
    r.getCell(amountCol).value = item.amount ? Math.round(item.amount * 100) / 100 : "";
    r.getCell(remarkCol).value = item.remark;
    for (let c = 1; c <= remarkCol; c++) {
      styleCell(r.getCell(c), isTotalCol(c) ? TOTAL_FILL : isPriceCol(c) ? PRICE_FILL : undefined, c === 2 ? "left" : "center");
      if (c === remarkCol) r.getCell(c).font = { ...FONT, size: 9 };
      if (isPriceCol(c)) r.getCell(c).numFmt = '#,##0.00';
    }
    r.height = 30;
  });

  if (items.length === 0) {
    const r = sheet.addRow([]);
    sheet.mergeCells(r.number, 1, r.number, remarkCol);
    r.getCell(1).value = "No material has been received at site for this project yet.";
    styleCell(r.getCell(1));
    r.getCell(1).font = { ...FONT, bold: false, italic: true };
  }

  // Totals row
  const totals = sheet.addRow(["", "TOTAL", ""]);
  cols.forEach((col, i) => (totals.getCell(firstQty + i).value = col.total));
  totals.getCell(totalCol).value = summary.total;
  if (grn) totals.getCell(cumulativeCol).value = summary.cumulativeTotal;
  const totalAmount = items.reduce((s, it) => s + (it.amount ?? 0), 0);
  totals.getCell(rateCol).value = "";
  totals.getCell(amountCol).value = Math.round(totalAmount * 100) / 100;
  for (let c = 1; c <= remarkCol; c++) {
    styleCell(totals.getCell(c), isTotalCol(c) ? TOTAL_FILL : isPriceCol(c) ? PRICE_FILL : HEADER_FILL, c === 2 ? "left" : "center");
    if (c === amountCol) totals.getCell(c).numFmt = '#,##0.00';
  }

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const fileName = `${grn ? grn.grnNo : project.projectId + "-GRN"}.xlsx`.replace(/[^\w.-]+/g, "-");
  return { buffer, fileName };
}
