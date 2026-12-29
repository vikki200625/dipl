import ExcelJS from "exceljs";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { StockLot } from "@/server/models/stock-lot";
import { Category } from "@/server/models/category";
import { connectDB } from "@/server/db/connection";

/**
 * DIPL Godown stock export: every active material with its catalogue fields
 * and stock position, one sheet per category (tab named by category code),
 * preceded by a Summary sheet (totals + per-category rollup). Quantities are
 * read live from inventory logs / price-batch lots, so the file always
 * matches the inventory pages at generation time.
 */

const TITLE_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FFA9D08E" } };
const HEADER_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FF8EA9DB" } };
const TOTAL_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
const SECTION_FILL: ExcelJS.FillPattern = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9E1F2" } };
const THIN: Partial<ExcelJS.Borders> = {
  top: { style: "thin" },
  left: { style: "thin" },
  bottom: { style: "thin" },
  right: { style: "thin" },
};
const FONT = { name: "Bookman Old Style", bold: true, size: 11 };
const r2 = (n: number) => Math.round(n * 100) / 100;

interface ExportRow {
  productId: string;
  name: string;
  size: string;
  make: string;
  modelNo: string;
  unit: string;
  billingType: string;
  mrp: number;
  latestRate: number;
  inHand: number;
  available: number;
  sentOut: number;
  value: number;
  minStock: number;
  countedIn: string;
  lastStocked: Date | null;
  specs: Record<string, string | number>;
}

function styleCell(cell: ExcelJS.Cell, fill?: ExcelJS.FillPattern, align: "left" | "center" | "right" = "center") {
  cell.font = FONT;
  cell.border = THIN;
  cell.alignment = { vertical: "middle", horizontal: align, wrapText: true };
  if (fill) cell.fill = fill;
}

/** Excel sheet names: max 31 chars, no []:*?/\ — fall back to truncating. */
function sheetTabName(raw: string, used: Set<string>): string {
  const clean = raw.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "Category";
  let name = clean;
  let n = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${n++})`;
    name = clean.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(name.toLowerCase());
  return name;
}

export async function buildInventoryExport() {
  await connectDB();
  const [materials, logs, lots, categories] = await Promise.all([
    Material.find({ isActive: true }).sort({ productId: 1 }).lean(),
    InventoryLog.find({}).lean(),
    StockLot.find({}).lean(),
    Category.find({ isDeleted: { $ne: true } }).select("name code").lean<{ name: string; code?: string }[]>(),
  ]);

  const codeByName = new Map(categories.map((c) => [c.name.trim().toLowerCase(), (c.code ?? "").trim().toUpperCase()]));
  const logByMaterial = new Map(logs.map((l) => [String(l.material), l]));
  const lotsByMaterial = new Map<string, typeof lots>();
  for (const lot of lots) {
    const arr = lotsByMaterial.get(String(lot.material)) ?? [];
    arr.push(lot);
    lotsByMaterial.set(String(lot.material), arr);
  }

  const rowsByCategory = new Map<string, ExportRow[]>();
  for (const m of materials) {
    const log = logByMaterial.get(String(m._id));
    const matLots = (lotsByMaterial.get(String(m._id)) ?? []).slice().sort((a, b) => +new Date(b.receivedAt ?? 0) - +new Date(a.receivedAt ?? 0));
    const latestLot = matLots[0];
    const batchValue = matLots.reduce((s, l) => s + (Number(l.remaining) || 0) * (Number(l.rate) || 0), 0);
    const inHand = Number(log?.quantity) || 0;
    const available = Number(log?.quantityToDispatch) || 0;
    const row: ExportRow = {
      productId: String(m.productId),
      name: String(m.name ?? ""),
      size: String(m.size ?? ""),
      make: String(m.make ?? ""),
      modelNo: String(m.modelNo ?? ""),
      unit: String(m.unit ?? ""),
      billingType: String(m.billingType ?? "billable"),
      mrp: Number(m.mrp) || 0,
      latestRate: latestLot ? Number(latestLot.rate) || 0 : Number(log?.purchasePrice) || 0,
      inHand,
      available,
      sentOut: Math.max(0, inHand - available),
      value: matLots.length ? r2(batchValue) : r2(Number(log?.totalValue) || 0),
      minStock: Number(m.minStock) || 0,
      countedIn: m.countedUnit ? `${m.countedUnitSize ?? ""} ${m.unit} = 1 ${m.countedUnit}`.trim() : "",
      lastStocked: latestLot?.receivedAt ? new Date(latestLot.receivedAt) : log?.addedAt ? new Date(log.addedAt) : null,
      specs: (m.specs ?? {}) as Record<string, string | number>,
    };
    const cat = String(m.category ?? "").trim() || "(no category)";
    rowsByCategory.set(cat, [...(rowsByCategory.get(cat) ?? []), row]);
  }

  const categoryNames = [...rowsByCategory.keys()].sort((a, b) => a.localeCompare(b));
  const totals = {
    items: materials.length,
    inStock: [...rowsByCategory.values()].flat().filter((r) => r.inHand > 0).length,
    outOfStock: [...rowsByCategory.values()].flat().filter((r) => r.inHand <= 0).length,
    lowStock: [...rowsByCategory.values()].flat().filter((r) => r.minStock > 0 && r.inHand <= r.minStock).length,
    inHandQty: [...rowsByCategory.values()].flat().reduce((s, r) => s + r.inHand, 0),
    availableQty: [...rowsByCategory.values()].flat().reduce((s, r) => s + r.available, 0),
    value: r2([...rowsByCategory.values()].flat().reduce((s, r) => s + r.value, 0)),
  };

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DIPL Hypercustomi software";
  workbook.created = new Date();
  const usedTabs = new Set<string>();

  /* ---- Sheet 1: Summary ---- */
  const sum = workbook.addWorksheet("Summary", {
    pageSetup: { orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  sum.getColumn(1).width = 34;
  sum.getColumn(2).width = 22;
  sum.getColumn(3).width = 18;
  sum.getColumn(4).width = 18;
  sum.getColumn(5).width = 20;
  sum.mergeCells(1, 1, 1, 5);
  const sumTitle = sum.getCell(1, 1);
  sumTitle.value = "DIPL GODOWN — MATERIALS STOCK EXPORT";
  styleCell(sumTitle, TITLE_FILL);
  sumTitle.font = { ...FONT, size: 14 };
  sum.getRow(1).height = 24;
  sum.mergeCells(2, 1, 2, 5);
  const sumBand = sum.getCell(2, 1);
  sumBand.value = `Generated ${new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })} · Active catalogue items with stock position (in-hand / available from inventory logs & price batches)`;
  styleCell(sumBand, SECTION_FILL, "left");

  let rNum = 4;
  const sumRow = (label: string, value: string | number, strong = false) => {
    sum.mergeCells(rNum, 1, rNum, 3);
    const a = sum.getCell(rNum, 1);
    a.value = label;
    styleCell(a, strong ? TOTAL_FILL : undefined, "left");
    const b = sum.getCell(rNum, 4);
    b.value = value;
    styleCell(b, strong ? TOTAL_FILL : undefined, "right");
    styleCell(sum.getCell(rNum, 5), strong ? TOTAL_FILL : undefined);
    rNum++;
  };
  sum.mergeCells(rNum, 1, rNum, 5);
  const totHead = sum.getCell(rNum, 1);
  totHead.value = "Inventory totals";
  styleCell(totHead, HEADER_FILL, "left");
  rNum++;
  sumRow("Total materials (active)", totals.items, true);
  sumRow("Categories", categoryNames.length);
  sumRow("Items in stock (in-hand > 0)", totals.inStock);
  sumRow("Out of stock", totals.outOfStock);
  sumRow("Low stock (at/below reorder level)", totals.lowStock);
  sumRow("Total quantity in hand", Math.round(totals.inHandQty * 100) / 100);
  sumRow("Total available to dispatch", Math.round(totals.availableQty * 100) / 100);
  sumRow("Total stock value (₹)", totals.value, true);
  rNum++;

  sum.mergeCells(rNum, 1, rNum, 5);
  const catHead = sum.getCell(rNum, 1);
  catHead.value = "Per-category rollup";
  styleCell(catHead, HEADER_FILL, "left");
  rNum++;
  const colHeaders = ["#", "Category", "Items", "In-hand qty", "Stock value (₹)"];
  colHeaders.forEach((h, i) => styleCell(sum.getCell(rNum, i + 1), HEADER_FILL));
  colHeaders.forEach((h, i) => {
    sum.getCell(rNum, i + 1).value = h;
  });
  rNum++;
  categoryNames.forEach((cat, idx) => {
    const rows = rowsByCategory.get(cat) ?? [];
    const vals: Array<string | number> = [
      idx + 1,
      cat,
      rows.length,
      Math.round(rows.reduce((s, x) => s + x.inHand, 0) * 100) / 100,
      r2(rows.reduce((s, x) => s + x.value, 0)),
    ];
    vals.forEach((v, i) => {
      const cell = sum.getCell(rNum, i + 1);
      cell.value = v;
      styleCell(cell, undefined, i === 1 ? "left" : "center");
      if (i >= 3) cell.numFmt = i === 4 ? '#,##0.00' : '#,##0.##';
    });
    rNum++;
  });
  sum.getCell(rNum, 2).value = "TOTAL";
  styleCell(sum.getCell(rNum, 1), TOTAL_FILL);
  styleCell(sum.getCell(rNum, 2), TOTAL_FILL, "left");
  const totCat = sum.getCell(rNum, 3);
  totCat.value = totals.items;
  styleCell(totCat, TOTAL_FILL);
  const totQty = sum.getCell(rNum, 4);
  totQty.value = Math.round(totals.inHandQty * 100) / 100;
  totQty.numFmt = '#,##0.##';
  styleCell(totQty, TOTAL_FILL);
  const totVal = sum.getCell(rNum, 5);
  totVal.value = totals.value;
  totVal.numFmt = '#,##0.00';
  styleCell(totVal, TOTAL_FILL);
  sum.views = [{ state: "frozen", ySplit: 2 }];

  /* ---- Category sheets ---- */
  const BASE_HEADERS = ["Code", "Name", "Size", "Make", "Model No", "Unit", "Billing", "MRP (₹)", "Latest purchase rate (₹)", "In hand", "Available", "Sent out", "Stock value (₹)", "Reorder level", "Counted in", "Last stocked"];
  for (const cat of categoryNames) {
    const rows = rowsByCategory.get(cat) ?? [];
    const specKeys = [...new Set(rows.flatMap((x) => Object.keys(x.specs ?? {})))].sort();
    const headers = [...BASE_HEADERS, ...specKeys];
    const code = codeByName.get(cat.toLowerCase());
    const tab = sheetTabName(code || cat, usedTabs);
    const sheet = workbook.addWorksheet(tab, {
      pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
      views: [{ state: "frozen", xSplit: 0, ySplit: 3 }],
    });
    const lastCol = headers.length;
    sheet.mergeCells(1, 1, 1, lastCol);
    const t = sheet.getCell(1, 1);
    t.value = `${cat} — ${rows.length} items`;
    styleCell(t, TITLE_FILL, "left");
    t.font = { ...FONT, size: 13 };
    sheet.getRow(1).height = 22;
    sheet.mergeCells(2, 1, 2, lastCol);
    const sub = sheet.getCell(2, 1);
    sub.value = `DIPL Godown materials export · Generated ${new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}`;
    styleCell(sub, SECTION_FILL, "left");
    headers.forEach((h, i) => {
      const cell = sheet.getCell(3, i + 1);
      cell.value = h;
      styleCell(cell, HEADER_FILL);
    });
    sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: lastCol } };

    const widths: Record<string, number> = { Code: 12, Name: 52, Size: 16, Make: 16, "Model No": 14, Unit: 8, Billing: 13, "MRP (₹)": 13, "Latest purchase rate (₹)": 15, "In hand": 11, Available: 11, "Sent out": 11, "Stock value (₹)": 16, "Reorder level": 12, "Counted in": 16, "Last stocked": 13 };
    headers.forEach((h, i) => {
      sheet.getColumn(i + 1).width = widths[h] ?? 14;
    });

    rows.forEach((row, idx) => {
      const vals: Array<string | number | Date> = [
        row.productId,
        row.name,
        row.size,
        row.make,
        row.modelNo,
        row.unit,
        row.billingType === "non-billable" ? "Non-billable" : "Billable",
        row.mrp || "",
        row.latestRate || "",
        row.inHand,
        row.available,
        row.sentOut,
        row.value,
        row.minStock || "",
        row.countedIn,
        row.lastStocked ?? "",
        ...specKeys.map((k) => row.specs[k] ?? ""),
      ];
      const r = sheet.addRow(vals);
      r.eachCell((cell, colNumber) => {
        styleCell(cell, undefined, colNumber === 2 ? "left" : "center");
        const h = headers[colNumber - 1];
        if (h === "MRP (₹)" || h === "Latest purchase rate (₹)" || h === "Stock value (₹)") cell.numFmt = '#,##0.00';
        else if (["In hand", "Available", "Sent out", "Reorder level"].includes(h)) cell.numFmt = '#,##0.##';
        else if (h === "Last stocked" && cell.value instanceof Date) cell.numFmt = 'dd-mmm-yyyy';
      });
      void idx;
    });

    const tot = sheet.addRow(["", `TOTAL — ${cat}`, "", "", "", "", "", "", "", rows.reduce((s, x) => s + x.inHand, 0), rows.reduce((s, x) => s + x.available, 0), rows.reduce((s, x) => s + x.sentOut, 0), r2(rows.reduce((s, x) => s + x.value, 0)), "", "", ""]);
    tot.eachCell((cell) => styleCell(cell, TOTAL_FILL));
    [10, 11, 12].forEach((c) => {
      tot.getCell(c).numFmt = '#,##0.##';
    });
    tot.getCell(13).numFmt = '#,##0.00';
  }

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const day = new Date().toISOString().slice(0, 10);
  return { buffer, fileName: `Dipl-Godown-Materials-${day}.xlsx`, totals, categories: categoryNames.length };
}
