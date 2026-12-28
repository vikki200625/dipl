import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { Project } from "@/server/models/project";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import "@/server/models/material";
import { rowQty, withPieces } from "@/lib/pieces";

/**
 * The complete record of everything sent to a project site — billable and
 * non-billable, at every status. Unlike a GRN (which only confirms delivered
 * quantities), this register is the client-facing "what has been supplied"
 * document, so it keeps the commercial columns for billable lines only.
 */

export interface SupplyRow {
  date: Date;
  expectedDate?: Date;
  deliveredAt?: Date;
  deliveryStatus: "requested" | "in_transit" | "delivered";
  productId: string;
  description: string;
  unit: string;
  billingType: "billable" | "non-billable";
  quantity: number;
  /** Pipe only: hand-typed pieces, when this row is the whole send. */
  pieces?: number;
  /** Pipe only: "5 MTR of 63 MTR (10 pc)", when it is one price batch of it. */
  partOf?: string;
  rate: number;
  value: number;
  referenceNo?: string;
  note?: string;
  raisedBy?: string;
}

export interface SupplyRegister {
  project: { _id: string; projectId: string; name: string; location?: string; customer?: { companyName: string } };
  rows: SupplyRow[];
  billable: SupplyRow[];
  nonBillable: SupplyRow[];
  totals: { billableQty: number; nonBillableQty: number; billableValue: number; nonBillableValue: number; lines: number };
}

const STATUS_LABEL: Record<string, string> = {
  requested: "Requested",
  in_transit: "In transit",
  delivered: "Delivered",
};
const show = (d?: Date) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const descriptionOf = (m: { name?: string; size?: string; make?: string } | null | undefined) =>
  [m?.size, m?.make, m?.name].map((s) => s?.trim()).filter(Boolean).join(" ").toUpperCase() || "MATERIAL";

export async function getSupplyRegister(projectId: string): Promise<SupplyRegister | null> {
  const project = await Project.findById(projectId)
    .select("projectId name location customer")
    .populate("customer", "companyName")
    .lean<SupplyRegister["project"]>();
  if (!project) return null;

  const logs = await ProjectSiteLog.find({ project: projectId, type: "dispatch" })
    .populate("material", "name size make unit")
    .populate("createdBy", "name")
    .sort({ date: 1, createdAt: 1 })
    .lean<{
      date: Date; expectedDate?: Date; deliveredAt?: Date;
      deliveryStatus: SupplyRow["deliveryStatus"];
      productId: string;
      material: { name?: string; size?: string; make?: string; unit?: string } | null;
      billingType?: "billable" | "non-billable";
      complimentary?: boolean;
      quantity: number; rate: number; value: number;
      pieces?: number; piecesFor?: number; sendId?: string;
      referenceNo?: string; note?: string;
      createdBy?: { name?: string } | null;
    }[]>();

  const rows: SupplyRow[] = logs.map((l) => {
    const billingType = l.billingType === "non-billable" || (!l.billingType && l.complimentary) ? "non-billable" : "billable";
    return {
      date: l.date,
      expectedDate: l.expectedDate,
      deliveredAt: l.deliveredAt,
      deliveryStatus: l.deliveryStatus,
      productId: l.productId,
      description: descriptionOf(l.material),
      unit: (l.material?.unit || "Nos").toUpperCase(),
      billingType,
      quantity: Math.round((l.quantity || 0) * 10000) / 10000,
      pieces: l.pieces && l.quantity === l.piecesFor ? l.pieces : undefined,
      partOf: l.pieces && l.quantity !== l.piecesFor ? rowQty(l, (l.material?.unit || "").toUpperCase()) : undefined,
      // Non-billable still has a real cost — DIPL pays it, the customer doesn't.
      rate: Math.round((l.rate || 0) * 10000) / 10000,
      value: Math.round((l.value || 0) * 100) / 100,
      referenceNo: l.referenceNo,
      note: l.note,
      raisedBy: l.createdBy?.name,
    };
  });
  const billable = rows.filter((r) => r.billingType === "billable");
  const nonBillable = rows.filter((r) => r.billingType === "non-billable");

  return {
    project: { ...project, _id: String(project._id) },
    rows,
    billable,
    nonBillable,
    totals: {
      billableQty: Math.round(billable.reduce((s, r) => s + r.quantity, 0) * 10000) / 10000,
      nonBillableQty: Math.round(nonBillable.reduce((s, r) => s + r.quantity, 0) * 10000) / 10000,
      billableValue: Math.round(billable.reduce((s, r) => s + r.value, 0) * 100) / 100,
      nonBillableValue: Math.round(nonBillable.reduce((s, r) => s + r.value, 0) * 100) / 100,
      lines: rows.length,
    },
  };
}

const FILL_HEAD = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF8EA9DB" } };
const FILL_SECTION = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFE2EFDA" } };
const FILL_TOTAL = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFFFFF00" } };
const BORDER = {
  top: { style: "thin" as const }, left: { style: "thin" as const },
  bottom: { style: "thin" as const }, right: { style: "thin" as const },
};
const FONT = { name: "Bookman Old Style", bold: true, size: 10 };
const HEADERS = [
  "Sr", "Date", "Code", "Description", "Unit", "Billing", "Qty", "Rate (₹)", "Value (₹)",
  "Status", "Expected", "Delivered on", "Reference / Remark", "Raised by",
];

function addRows(sheet: ExcelJS.Worksheet, rows: SupplyRow[]) {
  rows.forEach((r, i) => {
    const row = sheet.addRow([
      i + 1, show(r.date), r.productId, r.description, r.unit,
      r.billingType === "billable" ? "Billable" : "Non-billable — DIPL cost",
      r.quantity,
      Math.round(r.rate * 100) / 100,
      Math.round(r.value * 100) / 100,
      STATUS_LABEL[r.deliveryStatus] ?? r.deliveryStatus,
      show(r.expectedDate), show(r.deliveredAt),
      [r.partOf, r.referenceNo, r.note].filter(Boolean).join(" / "),
      r.raisedBy ?? "",
    ]);
    row.eachCell((cell, c) => {
      cell.font = FONT;
      cell.border = BORDER;
      cell.alignment = { vertical: "middle", wrapText: true, horizontal: c === 1 || c >= 7 && c <= 9 ? "right" : "left" };
      if (c === 7 && r.pieces) cell.numFmt = `${Number.isInteger(r.quantity) ? "0" : "0.00##"}" (${r.pieces} pc)"`;
      if (c === 8 || c === 9) cell.numFmt = "#,##0.00";
    });
    row.height = 28;
  });
}

function styleHeader(row: ExcelJS.Row, sheet: ExcelJS.Worksheet) {
  row.values = HEADERS;
  row.eachCell((cell) => {
    cell.font = FONT;
    cell.fill = FILL_HEAD;
    cell.border = BORDER;
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });
  row.height = 26;
  HEADERS.forEach((_, i) => { sheet.getColumn(i + 1).width = [6, 12, 12, 42, 8, 22, 18, 12, 14, 12, 12, 12, 36, 18][i]; });
  sheet.views = [{ state: "frozen", ySplit: 1 }];
}

export async function buildSupplyRegisterExcel(reg: SupplyRegister) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "DIPL Hypercustomi software";
  wb.created = new Date();

  const summary = wb.addWorksheet("Summary");
  summary.getColumn(1).width = 28;
  summary.getColumn(2).width = 70;
  const title = summary.addRow(["SUPPLY REGISTER", ""]);
  title.getCell(1).font = { ...FONT, size: 14 };
  [
    ["Project", `${reg.project.projectId} · ${reg.project.name}`],
    ["Customer", reg.project.customer?.companyName ?? "—"],
    ["Location", reg.project.location ?? "—"],
    ["Generated", new Date().toLocaleString("en-IN")],
    ["Total lines", reg.totals.lines],
    ["Billable quantity", reg.totals.billableQty],
    ["Non-billable quantity (free)", reg.totals.nonBillableQty],
    ["Billable value (₹)", Math.round(reg.totals.billableValue * 100) / 100],
  ].forEach(([k, v]) => {
    const r = summary.addRow([k, v]);
    r.getCell(1).font = FONT;
    r.getCell(2).font = { ...FONT, bold: false };
  });

  const all = wb.addWorksheet("All items");
  styleHeader(all.getRow(1), all);
  addRows(all, reg.rows);
  const total = all.addRow(["", "", "", "TOTAL", "", "", reg.totals.billableQty + reg.totals.nonBillableQty, "", Math.round(reg.totals.billableValue * 100) / 100, "", "", "", `Billable ${reg.totals.billableQty} · Free ${reg.totals.nonBillableQty}`, ""]);
  total.eachCell((cell) => { cell.font = FONT; cell.fill = FILL_TOTAL; cell.border = BORDER; });

  for (const [name, rows, label] of [
    ["Billable", reg.billable, "BILLABLE MATERIALS"],
    ["Non-billable", reg.nonBillable, "NON-BILLABLE MATERIALS — FREE OF CHARGE"],
  ] as const) {
    const sheet = wb.addWorksheet(name);
    const banner = sheet.addRow([label]);
    sheet.mergeCells(1, 1, 1, HEADERS.length);
    banner.eachCell((cell) => { cell.font = { ...FONT, size: 11 }; cell.fill = FILL_SECTION; });
    styleHeader(sheet.getRow(2), sheet);
    addRows(sheet, rows);
  }

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, fileName: `${reg.project.projectId}-supply-register.xlsx`.replace(/[^\w.-]+/g, "-") };
}

export async function buildSupplyRegisterPdf(reg: SupplyRegister) {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 32 });
  const chunks: Buffer[] = [];
  doc.on("data", (c) => chunks.push(c as Buffer));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  doc.font("Helvetica-Bold").fontSize(16).text("SUPPLY REGISTER", 32, 24);
  doc.font("Helvetica").fontSize(9).fillColor("#555555")
    .text(`${reg.project.projectId} · ${reg.project.name}   |   ${reg.project.customer?.companyName ?? ""}   |   ${reg.project.location ?? ""}`, 32, 44);
  doc.text(
    `Lines ${reg.totals.lines}   |   Billable qty ${reg.totals.billableQty}   |   Free qty ${reg.totals.nonBillableQty}   |   Billable value Rs. ${Math.round(reg.totals.billableValue).toLocaleString("en-IN")}`,
    32, 58, { width: 530, align: "right" });
  doc.moveTo(32, 74).lineTo(813, 74).strokeColor("#b8ad9c").stroke();

  const cols = [
    { label: "Date", w: 60, r: (r: SupplyRow) => show(r.date) },
    { label: "Code", w: 66, r: (r: SupplyRow) => r.productId },
    { label: "Description", w: 190, r: (r: SupplyRow) => r.description },
    { label: "Bill", w: 62, r: (r: SupplyRow) => r.billingType === "billable" ? "Billable" : "DIPL cost" },
    { label: "Qty", w: 56, r: (r: SupplyRow) => withPieces(String(r.quantity), r.pieces) },
    { label: "Rate", w: 60, r: (r: SupplyRow) => String(Math.round(r.rate * 100) / 100) },
    { label: "Value", w: 66, r: (r: SupplyRow) => String(Math.round(r.value * 100) / 100) },
    { label: "Status", w: 60, r: (r: SupplyRow) => STATUS_LABEL[r.deliveryStatus] ?? r.deliveryStatus },
    { label: "Reference", w: 145, r: (r: SupplyRow) => [r.partOf, r.referenceNo, r.note].filter(Boolean).join(" / ") },
  ];
  let x = 32;
  doc.font("Helvetica-Bold").fontSize(7);
  for (const c of cols) { doc.text(c.label, x, 84, { width: c.w - 4 }); x += c.w; }
  doc.moveTo(32, 98).lineTo(813, 98).strokeColor("#e4ddd2").stroke();

  let y = 104;
  doc.font("Helvetica").fontSize(7);
  for (const r of reg.rows) {
    if (y > 520) { doc.addPage(); y = 40; }
    x = 32;
    for (const c of cols) {
      doc.fillColor(r.billingType === "non-billable" ? "#1f7a4d" : "#16140e").text(c.r(r), x, y, { width: c.w - 4, ellipsis: true });
      x += c.w;
    }
    y += 12;
  }
  doc.end();
  const buffer = await done;
  return { buffer, fileName: `${reg.project.projectId}-supply-register.pdf`.replace(/[^\w.-]+/g, "-") };
}
