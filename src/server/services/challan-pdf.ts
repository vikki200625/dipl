import PDFDocument from "pdfkit";
import { PO_LETTERHEAD } from "@/config/brand";
import { rupeesInWords } from "@/lib/number-words";

const money = (n: number) => Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n: number, unit?: string) => {
  const v = Math.abs(n % 1) < 0.005 ? Math.round(n).toLocaleString("en-IN") : n.toFixed(2);
  return unit ? `${v} ${unit}` : v;
};
const paperDate = (d: string | Date) =>
  new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, " / ");

const PAGE_MARGIN = 36;
const PAGE_WIDTH = 595.28;
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
const INK = "#000000";

interface Line {
  productId: string;
  quantity: number;
  rate: number;
  deliveryStatus: "in_transit" | "delivered";
  material?: { name: string; make?: string; size?: string; unit: string };
}

interface ChallanDetail {
  challanNo: string;
  dispatchDate: string;
  createdAt: string;
  transportMode: "Road" | "Rail" | "Air";
  vehicleNumber?: string;
  ewayBillNo?: string;
  reason: string;
  placeOfSupply?: string;
  timeOfSupply?: string;
  gstPercent: number;
  project: {
    projectId: string;
    name: string;
    location?: string;
    customer?: { companyName: string; address?: string; city?: string; state?: string; pincode?: string; gst?: string };
  };
  site?: { address?: string; city?: string; state?: string; pincode?: string } | null;
  lines: Line[];
}

function cell(doc: PDFKit.PDFDocument, x: number, y: number, w: number, h: number, text: string, opts?: { bold?: boolean; align?: "left" | "right" | "center" }) {
  doc.rect(x, y, w, h).strokeColor(INK).lineWidth(0.6).stroke();
  doc
    .font(opts?.bold ? "Helvetica-Bold" : "Helvetica")
    .fontSize(7.5)
    .fillColor(INK)
    .text(text, x + 2, y + h / 2 - 4, { width: w - 4, align: opts?.align ?? "left", lineBreak: false });
}

/** Renders a delivery challan as a PDF buffer — the same document the challan page prints, built server-side for WhatsApp. */
export function renderChallanPdf(c: ChallanDetail): Promise<Buffer> {
  const cust = c.project.customer;
  const consigneeState = c.site?.state || cust?.state || "";
  const consigneeAddress =
    [c.site?.address, c.site?.city, c.site?.pincode].filter(Boolean).join(", ") ||
    [cust?.address, cust?.city, cust?.pincode].filter(Boolean).join(", ") ||
    c.project.location ||
    "";
  const intraState = !consigneeState || consigneeState.toLowerCase().includes(PO_LETTERHEAD.state.toLowerCase());
  const g = c.gstPercent ?? 18;
  const cgst = intraState ? g / 2 : 0;
  const sgst = intraState ? g / 2 : 0;
  const igst = intraState ? 0 : g;

  const rows = c.lines.map((l) => {
    const taxable = l.quantity * l.rate;
    return { ...l, taxable, total: taxable * (1 + g / 100) };
  });
  const totalQty = rows.reduce((s, r) => s + r.quantity, 0);
  const totalTaxable = rows.reduce((s, r) => s + r.taxable, 0);
  const grand = rows.reduce((s, r) => s + r.total, 0);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: PAGE_MARGIN });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    let y = PAGE_MARGIN;

    // ── Letterhead ──
    cell(doc, PAGE_MARGIN, y, CONTENT_WIDTH, 60, "", {});
    doc.font("Helvetica-Bold").fontSize(15).fillColor(INK).text(PO_LETTERHEAD.name, PAGE_MARGIN, y + 6, { width: CONTENT_WIDTH, align: "center" });
    doc.font("Helvetica").fontSize(8).text(PO_LETTERHEAD.address, PAGE_MARGIN + 60, y + 26, { width: CONTENT_WIDTH - 120, align: "center" });
    doc.font("Helvetica").fontSize(8).text(`GSTIN: ${PO_LETTERHEAD.gstn}  |  Contact: ${PO_LETTERHEAD.mobile}`, PAGE_MARGIN, y + 44, { width: CONTENT_WIDTH, align: "center" });
    y += 60;

    cell(doc, PAGE_MARGIN, y, CONTENT_WIDTH, 32, "", {});
    doc.font("Helvetica-Bold").fontSize(12).text("DELIVERY CHALLAN", PAGE_MARGIN, y + 4, { width: CONTENT_WIDTH, align: "center" });
    doc.font("Helvetica").fontSize(7).text("(Issued under Rule 55 of the CGST Rules, 2017)", PAGE_MARGIN, y + 19, { width: CONTENT_WIDTH, align: "center" });
    y += 32;

    // ── Dispatch & challan details, two columns ──
    const half = CONTENT_WIDTH / 2;
    const detailRows: [string, string, string, string][] = [
      ["Challan No", c.challanNo, "Challan Date", paperDate(c.dispatchDate)],
      ["Transport Mode", c.transportMode, "Time of Supply", c.timeOfSupply || new Date(c.createdAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })],
      ["Vehicle Number", c.vehicleNumber || "—", "Place of Supply", c.placeOfSupply || "—"],
      ["E-Way Bill No", c.ewayBillNo || "—", "Reason for Delivery", c.reason || "Transfer"],
    ];
    for (const [l1, v1, l2, v2] of detailRows) {
      cell(doc, PAGE_MARGIN, y, half, 16, `${l1}: ${v1}`, {});
      cell(doc, PAGE_MARGIN + half, y, half, 16, `${l2}: ${v2}`, {});
      y += 16;
    }

    // ── Consignor / consignee ──
    cell(doc, PAGE_MARGIN, y, half, 50, "", {});
    doc.font("Helvetica-Bold").fontSize(7.5).text("Consignor (Shipped From)", PAGE_MARGIN + 3, y + 3);
    doc.font("Helvetica").fontSize(7.5).text(
      `${PO_LETTERHEAD.name}\n${PO_LETTERHEAD.address}\nGSTIN: ${PO_LETTERHEAD.gstn}`,
      PAGE_MARGIN + 3,
      y + 14,
      { width: half - 6 }
    );
    cell(doc, PAGE_MARGIN + half, y, half, 50, "", {});
    doc.font("Helvetica-Bold").fontSize(7.5).text("Consignee (Shipped To)", PAGE_MARGIN + half + 3, y + 3);
    doc.font("Helvetica").fontSize(7.5).text(
      `${cust?.companyName ?? c.project.name}\n${consigneeAddress}\n${c.project.projectId} · ${c.project.name}${cust?.gst ? ` · GSTIN ${cust.gst}` : ""}`,
      PAGE_MARGIN + half + 3,
      y + 14,
      { width: half - 6 }
    );
    y += 50;

    // ── Goods table ──
    const cols = [
      { label: "#", w: 18 },
      { label: "Description", w: 190 },
      { label: "Qty", w: 55 },
      { label: "Taxable", w: 70 },
      { label: "CGST%", w: 40 },
      { label: "SGST%", w: 40 },
      { label: "IGST%", w: 40 },
      { label: "Total", w: 70 },
    ];
    let x = PAGE_MARGIN;
    for (const col of cols) {
      cell(doc, x, y, col.w, 16, col.label, { bold: true, align: col.label === "Description" || col.label === "#" ? "left" : "right" });
      x += col.w;
    }
    y += 16;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (y > 760) {
        doc.addPage();
        y = PAGE_MARGIN;
      }
      x = PAGE_MARGIN;
      const desc = `${r.material?.name ?? r.productId}${r.material?.size ? ` ${r.material.size}` : ""} (${r.productId})`;
      const vals = [String(i + 1), desc, qty(r.quantity, r.material?.unit), money(r.taxable), String(cgst), String(sgst), String(igst), money(r.total)];
      for (let c = 0; c < cols.length; c++) {
        cell(doc, x, y, cols[c].w, 16, vals[c], { align: c <= 1 ? "left" : "right" });
        x += cols[c].w;
      }
      y += 16;
    }

    x = PAGE_MARGIN;
    const totalVals = ["", "TOTAL", qty(totalQty), money(totalTaxable), "", "", "", money(grand)];
    for (let c = 0; c < cols.length; c++) {
      cell(doc, x, y, cols[c].w, 16, totalVals[c], { bold: true, align: c <= 1 ? "left" : "right" });
      x += cols[c].w;
    }
    y += 16;

    cell(doc, PAGE_MARGIN, y, CONTENT_WIDTH, 20, `Amount in Words: ${rupeesInWords(grand)}`, {});
    y += 30;

    doc.font("Helvetica").fontSize(7.5).fillColor(INK);
    doc.text("Receiver's Signature (Name, Date & Company Stamp)", PAGE_MARGIN, y + 40);
    doc.text(`Authorized Signatory — For ${PO_LETTERHEAD.name}`, PAGE_MARGIN + half, y + 40);

    doc.end();
  });
}
