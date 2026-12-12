import PDFDocument from "pdfkit";
import path from "path";
import type { CeoReportData } from "./ceo-report";

// PDFKit's built-in fonts only cover WinAnsi — no ₹ glyph — so amounts print as "Rs."
// instead of the ₹ symbol used on screen, same convention as the project report PDF.
const rs = (n: number) => (n < 0 ? "-Rs. " : "Rs. ") + Math.round(Math.abs(n)).toLocaleString("en-IN");
const rsShort = (n: number) => {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e7) return `${sign}Rs. ${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}Rs. ${(abs / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `${sign}Rs. ${(abs / 1e3).toFixed(1)} K`;
  return `${sign}Rs. ${abs.toFixed(0)}`;
};
const qty = (n: number, unit?: string) => {
  const v = Math.abs(n % 1) < 0.005 ? Math.round(n).toLocaleString("en-IN") : n.toFixed(2);
  return unit ? `${v} ${unit}` : v;
};
const shortDateTime = (d: string | Date) =>
  new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
// Compact, single-line form for table cells — avoids the am/pm comma format wrapping
// onto a second line inside a narrow column and colliding with the row below it.
const compactDateTime = (d: string | Date) => {
  const dt = new Date(d);
  const day = String(dt.getDate()).padStart(2, "0");
  const month = dt.toLocaleString("en-IN", { month: "short" });
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${day}-${month} ${hh}:${mm}`;
};

const PAGE_MARGIN = 40;
const PAGE_WIDTH = 595.28;
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
const BOTTOM_LIMIT = 841.89 - PAGE_MARGIN;
const INK = "#16140e";
const MUTED = "#6f5f52";
const FAINT = "#9a9286";
const LINE = "#e4ddd2";
const RULE = "#b8ad9c";
const NEG = "#b42318";
const HEADER_BG = "#ece4d4";
const HIGHLIGHT_BG = "#fdeaea";

interface Col {
  label: string;
  width: number;
  align?: "left" | "right" | "center";
  render: (row: Record<string, unknown>) => string;
  color?: (row: Record<string, unknown>) => string | undefined;
}

function drawHeader(doc: PDFKit.PDFDocument, windowLabel: string) {
  try {
    doc.image(path.join(process.cwd(), "public", "image.png"), PAGE_MARGIN, 28, { width: 30 });
  } catch {
    // logo missing — report still generates without it
  }
  doc.font("Helvetica-Bold").fontSize(18).fillColor(INK).text("DIPL", PAGE_MARGIN + 38, 30);
  doc.font("Helvetica").fontSize(8).fillColor(FAINT).text("Fire safety · Goregaon", PAGE_MARGIN + 38, 50);
  doc
    .font("Helvetica")
    .fontSize(8)
    .fillColor(FAINT)
    .text(
      `Generated ${new Date().toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`,
      PAGE_MARGIN,
      30,
      { width: CONTENT_WIDTH, align: "right" }
    );
  doc.moveTo(PAGE_MARGIN, 68).lineTo(PAGE_WIDTH - PAGE_MARGIN, 68).strokeColor(LINE).lineWidth(1).stroke();
  doc.font("Helvetica-Bold").fontSize(9).fillColor(MUTED).text("CEO REPORT — 24-HOUR ACTIVITY SUMMARY", PAGE_MARGIN, 76, {
    width: CONTENT_WIDTH,
    align: "center",
    characterSpacing: 1.2,
  });
  doc.font("Helvetica").fontSize(7.5).fillColor(FAINT).text(windowLabel, PAGE_MARGIN, 90, { width: CONTENT_WIDTH, align: "center" });
  doc.y = 106;
}

function ensureSpace(doc: PDFKit.PDFDocument, needed: number) {
  if (doc.y + needed > BOTTOM_LIMIT) doc.addPage();
}

function sectionTitle(doc: PDFKit.PDFDocument, title: string, subtitle?: string, followedByRowHeight = 0) {
  ensureSpace(doc, 34 + (followedByRowHeight ? 18 + followedByRowHeight : 0));
  doc.font("Helvetica-Bold").fontSize(11.5).fillColor(INK).text(title.toUpperCase(), PAGE_MARGIN, doc.y, { characterSpacing: 0.4 });
  if (subtitle) doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(subtitle, PAGE_MARGIN, doc.y + 2, { width: CONTENT_WIDTH });
  doc.moveDown(0.4);
}

/** Same gridded, bordered table used by the project report, for a consistent, formal, lined document. */
function drawTable(doc: PDFKit.PDFDocument, columns: Col[], rows: Record<string, unknown>[], opts?: { rowHeight?: number; highlight?: boolean }) {
  const rowHeight = opts?.rowHeight ?? 17;
  const colX: number[] = [];
  let cursor = PAGE_MARGIN;
  for (const c of columns) {
    colX.push(cursor);
    cursor += c.width;
  }
  const tableRight = cursor;
  const vLines = (top: number, bottom: number) => {
    doc.strokeColor(LINE).lineWidth(0.5);
    for (const cx of [...colX, tableRight]) doc.moveTo(cx, top).lineTo(cx, bottom).stroke();
  };
  const hLine = (y: number, color: string, width: number) => doc.moveTo(PAGE_MARGIN, y).lineTo(tableRight, y).strokeColor(color).lineWidth(width).stroke();

  function drawHeaderRow() {
    const y = doc.y;
    doc.fillColor(HEADER_BG).rect(PAGE_MARGIN, y, tableRight - PAGE_MARGIN, 18).fill();
    let x = PAGE_MARGIN;
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(MUTED);
    for (const c of columns) {
      doc.text(c.label.toUpperCase(), x + 5, y + 5, { width: c.width - 9, align: c.align ?? "left" });
      x += c.width;
    }
    hLine(y, RULE, 0.9);
    vLines(y, y + 18);
    hLine(y + 18, RULE, 0.7);
    doc.y = y + 18;
  }

  if (rows.length === 0) {
    ensureSpace(doc, 18 + rowHeight);
    drawHeaderRow();
    const y = doc.y;
    doc.font("Helvetica-Oblique").fontSize(8).fillColor(FAINT).text("Nothing recorded.", PAGE_MARGIN + 5, y + 4, { width: tableRight - PAGE_MARGIN - 9 });
    vLines(y, y + rowHeight);
    hLine(y + rowHeight, RULE, 0.9);
    doc.y = y + rowHeight;
    doc.moveDown(1);
    return;
  }

  ensureSpace(doc, 18 + rowHeight);
  drawHeaderRow();

  rows.forEach((row, i) => {
    if (doc.y + rowHeight > BOTTOM_LIMIT) {
      doc.addPage();
      drawHeaderRow();
    }
    const y = doc.y;
    if (opts?.highlight) {
      doc.fillColor(HIGHLIGHT_BG).rect(PAGE_MARGIN, y, tableRight - PAGE_MARGIN, rowHeight).fill();
    }
    let x = PAGE_MARGIN;
    for (const c of columns) {
      const text = c.render(row);
      const color = c.color?.(row) ?? INK;
      doc.font("Helvetica").fontSize(8).fillColor(color);
      doc.text(text, x + 5, y + 4, { width: c.width - 9, align: c.align ?? "left" });
      x += c.width;
    }
    vLines(y, y + rowHeight);
    hLine(y + rowHeight, i === rows.length - 1 ? RULE : LINE, i === rows.length - 1 ? 0.9 : 0.5);
    doc.y = y + rowHeight;
  });

  doc.moveDown(1);
}

interface KV {
  label: string;
  value: string;
  bold?: boolean;
  color?: string;
}

function kvTable(doc: PDFKit.PDFDocument, rows: KV[], opts?: { labelWidth?: number }) {
  const labelWidth = opts?.labelWidth ?? 320;
  const cols: Col[] = [
    { label: "Metric", width: labelWidth, render: (r) => r.label as string },
    { label: "Value", width: CONTENT_WIDTH - labelWidth, align: "right", render: (r) => r.value as string, color: (r) => r.color as string | undefined },
  ];
  drawTable(doc, cols, rows as unknown as Record<string, unknown>[]);
}

/**
 * The CEO Report, laid out exactly as shown on screen, as a single neatly
 * formatted PDF with the DIPL letterhead — every row for the 24-hour window,
 * never truncated.
 */
export async function buildCeoReportPdf(data: CeoReportData): Promise<Buffer> {
  const windowLabel = `${shortDateTime(data.windowStart)} to ${shortDateTime(data.generatedAt)}`;

  const doc = new PDFDocument({ size: "A4", margin: PAGE_MARGIN, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  drawHeader(doc, windowLabel);

  const summary = `In the last 24 hours the portal recorded ${data.totalActions} actions: ${data.procurement.posRaisedCount} purchase order(s) raised worth ${rsShort(data.procurement.poValueRaised)}, ${data.dispatch.sentCount} dispatch(es) sent, ${data.dispatch.deliveredCount} delivery(ies) confirmed${data.dispatch.shortDeliveriesCount > 0 ? ` (${data.dispatch.shortDeliveriesCount} short)` : ""}, ${data.procurement.invoicesCount} invoice(s) captured worth ${rsShort(data.procurement.invoicesValue)}, ${data.projects.newProjectsCount} new project(s), and ${data.deletions.count} item(s) deleted.`;
  doc.font("Helvetica").fontSize(9).fillColor(INK).text(summary, PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
  doc.moveDown(0.8);

  // ── Headline KPIs ──
  sectionTitle(doc, "Headline figures", undefined, 17 * 6);
  kvTable(doc, [
    { label: "Purchase orders raised", value: String(data.procurement.posRaisedCount) },
    { label: "Purchase order value raised", value: rs(data.procurement.poValueRaised) },
    { label: "Deliveries received", value: String(data.procurement.receiptsCount) },
    { label: "Invoices captured", value: `${data.procurement.invoicesCount} · ${rs(data.procurement.invoicesValue)}` },
    { label: "Dispatches sent to site", value: String(data.dispatch.sentCount) },
    { label: "Deliveries confirmed at site", value: String(data.dispatch.deliveredCount) },
    {
      label: "Short deliveries flagged",
      value: String(data.dispatch.shortDeliveriesCount),
      bold: data.dispatch.shortDeliveriesCount > 0,
      color: data.dispatch.shortDeliveriesCount > 0 ? NEG : undefined,
    },
    { label: "New materials added / stock adjusted", value: `${data.inventory.newMaterials} / ${data.inventory.stockAdjustments}` },
    { label: "New projects", value: String(data.projects.newProjectsCount) },
    { label: "WhatsApp sent / received / failed", value: `${data.whatsapp.sent} / ${data.whatsapp.received} / ${data.whatsapp.failed}` },
    { label: "Items deleted", value: String(data.deletions.count) },
    { label: "Low stock alerts (current)", value: String(data.inventory.lowStockCount) },
    { label: "Dispatches pending at site (current)", value: String(data.dispatch.pendingDeliveries) },
    { label: "Shortfalls still outstanding (current)", value: String(data.dispatch.outstandingShortfalls) },
  ]);

  // ── POs Raised ──
  sectionTitle(doc, "Purchase orders raised", undefined, 17 * 4);
  drawTable(
    doc,
    [
      { label: "Order No", width: 75, render: (r) => r.orderNo as string },
      { label: "Vendor", width: 165, render: (r) => r.vendorName as string },
      { label: "Amount", width: 85, align: "right", render: (r) => rs(r.totalAmount as number) },
      { label: "Destination", width: 85, render: (r) => r.destination as string },
      { label: "Status", width: 105.28, render: (r) => (r.status as string)?.toUpperCase() },
    ],
    data.procurement.posRaised
  );

  // ── Deliveries Received ──
  sectionTitle(doc, "Deliveries received", undefined, 17 * 4);
  drawTable(
    doc,
    [
      { label: "Order No", width: 70, render: (r) => r.orderNo as string },
      { label: "Vendor", width: 150, render: (r) => r.vendorName as string },
      { label: "Challan No", width: 85, render: (r) => (r.challanNumber as string) || "—" },
      { label: "Received By", width: 100, render: (r) => (r.receivedBy as string) || "—" },
      { label: "Received At", width: 70, render: (r) => (r.receivedAt ? compactDateTime(r.receivedAt as string) : "—") },
      { label: "Items", width: 40.28, align: "right", render: (r) => String(r.items) },
    ],
    data.procurement.receipts
  );

  // ── Invoices Captured ──
  sectionTitle(doc, "Invoices captured", undefined, 17 * 4);
  drawTable(
    doc,
    [
      { label: "Invoice No", width: 120, render: (r) => r.invoiceNo as string },
      { label: "Vendor", width: 245.28, render: (r) => r.vendorName as string },
      { label: "Total", width: 150, align: "right", render: (r) => rs(r.total as number) },
    ],
    data.procurement.invoicesCaptured
  );

  // ── Dispatches Delivered ──
  sectionTitle(doc, "Dispatches confirmed delivered at site", undefined, 17 * 4);
  drawTable(
    doc,
    [
      { label: "Project", width: 70, render: (r) => r.projectCode as string },
      { label: "Project Name", width: 135, render: (r) => r.projectName as string },
      { label: "Material", width: 155, render: (r) => r.materialName as string },
      { label: "Quantity", width: 75, align: "right", render: (r) => qty(r.quantity as number, r.unit as string) },
      { label: "Delivered", width: 80.28, render: (r) => (r.deliveredAt ? compactDateTime(r.deliveredAt as string) : "—") },
    ],
    data.dispatch.delivered
  );

  // ── Short Deliveries ──
  sectionTitle(
    doc,
    "Short deliveries",
    data.dispatch.shortDeliveriesCount > 0 ? "Confirmed with less than what was dispatched — the shortfall is tracked separately as outstanding." : undefined,
    28 * 4
  );
  drawTable(
    doc,
    [
      { label: "Project", width: 60, render: (r) => r.projectCode as string },
      { label: "Project Name", width: 105, render: (r) => r.projectName as string },
      { label: "Material", width: 110, render: (r) => r.materialName as string },
      { label: "Note", width: 190.28, render: (r) => r.note as string },
      { label: "Date", width: 50, render: (r) => (r.deliveredAt ? compactDateTime(r.deliveredAt as string) : "—") },
    ],
    data.dispatch.shortDeliveries,
    { rowHeight: 28, highlight: data.dispatch.shortDeliveriesCount > 0 }
  );

  // ── Inventory ──
  sectionTitle(doc, `Inventory — ${data.inventory.newMaterials} new, ${data.inventory.stockAdjustments} adjusted`, undefined, 17 * 4);
  drawTable(
    doc,
    [
      { label: "Material", width: 220, render: (r) => r.name as string },
      { label: "Action", width: 65, render: (r) => ((r.action as string) === "create" ? "New" : "Adjusted") },
      { label: "Quantity", width: 65, align: "right", render: (r) => (r.quantity == null ? "—" : String(r.quantity)) },
      { label: "By", width: 90, render: (r) => r.by as string },
      { label: "Date", width: 75.28, render: (r) => compactDateTime(r.date as string) },
    ],
    data.inventory.trail
  );

  // ── New Projects ──
  sectionTitle(doc, "New projects", undefined, 17 * 4);
  drawTable(
    doc,
    [
      { label: "Code", width: 80, render: (r) => r.projectId as string },
      { label: "Name", width: 200, render: (r) => r.name as string },
      { label: "Status", width: 90, render: (r) => (r.status as string)?.toUpperCase() },
      { label: "Contract Value", width: 145.28, align: "right", render: (r) => rs(r.contractValue as number) },
    ],
    data.projects.newProjects
  );

  // ── Deletions ──
  sectionTitle(doc, "Items deleted", undefined, 17 * 4);
  drawTable(
    doc,
    [
      { label: "Type", width: 90, render: (r) => r.type as string },
      { label: "Code", width: 85, render: (r) => r.code as string },
      { label: "Label", width: 180, render: (r) => r.label as string },
      { label: "Deleted By", width: 90, render: (r) => r.deletedBy as string },
      { label: "Deleted At", width: 70.28, render: (r) => compactDateTime(r.deletedAt as string) },
    ],
    data.deletions.items as unknown as Record<string, unknown>[]
  );

  // ── Activity by area ──
  sectionTitle(doc, "Activity by area", "Every change recorded in the audit trail, grouped by module.", 17 * 4);
  drawTable(
    doc,
    [
      { label: "Area", width: 150, render: (r) => r.moduleLabel as string },
      { label: "Total", width: 60, align: "right", render: (r) => String(r.count) },
      {
        label: "Breakdown",
        width: 305.28,
        render: (r) =>
          Object.entries(r.actions as Record<string, number>)
            .map(([a, n]) => `${a}: ${n}`)
            .join(", "),
      },
    ],
    data.activityByArea as unknown as Record<string, unknown>[]
  );

  // ── Full activity feed ──
  sectionTitle(doc, "Full activity feed", "Every event recorded in the last 24 hours, newest first.", 24 * 4);
  drawTable(
    doc,
    [
      { label: "Date", width: 75, render: (r) => compactDateTime(r.date as string) },
      { label: "Area", width: 75, render: (r) => r.moduleLabel as string },
      { label: "Action", width: 55, render: (r) => r.action as string },
      { label: "By", width: 75, render: (r) => r.actor as string },
      { label: "Description", width: 235.28, render: (r) => r.text as string },
    ],
    data.activity as unknown as Record<string, unknown>[],
    { rowHeight: 24 }
  );

  // Footer page numbers — bottom margin is zeroed for this one draw on each page, since
  // PDFKit's .text() would otherwise silently start a new page past the normal margin.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    doc
      .font("Helvetica")
      .fontSize(7.5)
      .fillColor(FAINT)
      .text(`DIPL · CEO Report · Page ${i + 1} of ${range.count}`, PAGE_MARGIN, 812, { width: CONTENT_WIDTH, align: "center" });
  }

  doc.end();
  return done;
}
