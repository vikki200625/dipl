import { Vendor } from "@/server/models/vendor";
import { PurchaseOrder, type IPoLine } from "@/server/models/purchase-order";
import { PrimaryOrder, type IPrimaryOrderLine } from "@/server/models/primary-order";
import { Product } from "@/server/models/product";
import { Material } from "@/server/models/material";
import { VendorInvoice } from "@/server/models/vendor-invoice";

/**
 * Supplier-invoice PDF reading (Cavitak "TAX INVOICE" format and close
 * variants): pulls the invoice header and the goods table out of the PDF
 * text, then matches the seller, the PO (from "Customer Ref No") and every
 * line to the catalogue, and works out how much of the PO is still short
 * once this bill is counted. Nothing is written here — the capture form
 * shows the result for a person to confirm before it posts to stock.
 */

export interface ParsedInvoiceLine {
  description: string;
  hsn?: string;
  quantity: number;
  uom?: string;
  rate: number;
  gstPercent: number;
  taxable: number;
  total: number;
}

export interface ParsedInvoice {
  invoiceNo?: string;
  invoiceDate?: string; // ISO date
  sellerName?: string;
  customerRefNo?: string;
  lines: ParsedInvoiceLine[];
  taxableTotal?: number;
  gstTotal?: number;
  grandTotal?: number;
}

export interface MatchedInvoiceLine extends ParsedInvoiceLine {
  productId?: string; // catalogue _id when matched
  itemModel?: "Product" | "Material";
  sku?: string;
  matchedName?: string;
  matchKind?: "po" | "exact" | "model" | "none";
}

export interface PoShortageLine {
  sku?: string;
  name: string;
  ordered: number;
  remainingBefore: number;
  invoicedQty: number;
  shortQty: number; // remainingBefore - invoicedQty, min 0
  excessQty: number; // invoicedQty - remainingBefore, min 0
}

export interface InvoiceMatch {
  vendor?: { _id: string; vendorName: string };
  purchaseOrder?: { _id: string; poNumber: string; source: "purchase" | "primary"; destination?: string; projectName?: string };
  /** The matched PO's lines in picker shape, so the capture form can select it straight away. */
  poLines: { lineId?: string; productId: string; sku?: string; name: string; quantity: number; receivedQty: number; rate: number }[];
  lines: MatchedInvoiceLine[];
  shortage: PoShortageLine[];
  shortItemCount: number;
}

const num = (s: string) => Number(s.replace(/,/g, ""));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** PO numbers arrive as "DIPL- 264 /26-27"; stored as "DIPL - 264/26-27". Compare space-free. */
const normNo = (s: string) => s.toUpperCase().replace(/\s+/g, "");
const normText = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Extract text lines (top-to-bottom) from a PDF buffer, grouping items that sit on the same visual row. */
export async function extractPdfLines(buffer: Buffer): Promise<string[]> {
  // Loaded lazily: pdfjs is a heavy server-only dependency.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableFontFace: true }).promise;
  const lines: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    type Item = { x: number; y: number; s: string };
    const items: Item[] = [];
    for (const it of tc.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      items.push({ x: it.transform[4], y: it.transform[5], s: it.str });
    }
    // Cluster items whose baselines are within a few points — table cells in
    // the same row print at slightly different heights (e.g. the Rate cell).
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: Item[][] = [];
    for (const it of items) {
      const row = rows.find((r) => Math.abs(r[0].y - it.y) <= 3);
      if (row) row.push(it);
      else rows.push([it]);
    }
    rows.sort((a, b) => b[0].y - a[0].y);
    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
      lines.push(row.map((i) => i.s).join(" ").replace(/\s+/g, " ").trim());
    }
  }
  return lines.filter(Boolean);
}

/** "22/12/2026" → "2026-12-22"; also accepts DD-MM-YYYY. */
function toIsoDate(s: string): string | undefined {
  const m = s.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (!m) return undefined;
  const [, d, mo, y] = m;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

const MONEY = /^-?[\d,]+\.\d{2}$/;

/**
 * A goods-table row, e.g.
 * "1 SI0005430- RAVEL 85.31.1020 6.00 Nos 535.00 0.00 3210.00 9.00 288.90 9.00 288.90 3787.80"
 * = Sr, description…, HSN, Qty, UOM, Rate, Disc%, Taxable, CGST%+Amt, SGST%+Amt, Total.
 * Inter-state bills print IGST instead (one rate+amount pair) — handled by
 * falling back to the GST rate implied by (total − taxable).
 */
const ROW_RE = /^\s*(\d+)\s+(.+?)\s+(\d{2,5}(?:\.\d{1,4})*)\s+([\d,]+(?:\.\d+)?)\s+([A-Za-z]{1,5}(?:\s?[A-Za-z]{0,3})?)\s+(.*)$/;

interface RowTail {
  rate: number;
  gstPercent: number;
  taxable: number;
  total: number;
}

function parseRowTail(tail: string, quantity: number): RowTail | null {
  const nums = tail.trim().split(/\s+/).filter((t) => MONEY.test(t) || /^\d+\.\d+$/.test(t)).map(num);
  if (nums.length < 4) return null;
  const rate = nums[0];
  const taxable = nums.find((n) => Math.abs(n - r2(quantity * rate)) < 0.02 * Math.max(1, quantity)) ?? nums[2];
  const total = nums[nums.length - 1];
  // CGST% + SGST% when the bill prints both pairs (9 + 9 = 18).
  const ti = nums.indexOf(taxable);
  let gstPercent = 0;
  if (ti >= 0 && nums.length >= ti + 5) gstPercent = nums[ti + 1] + nums[ti + 3];
  if (!gstPercent && taxable > 0 && total > taxable) gstPercent = r2(((total - taxable) / taxable) * 100);
  return { rate, gstPercent, taxable, total };
}

export function parseSupplierInvoice(lines: string[]): ParsedInvoice {
  const text = lines.join("\n");
  const grab = (re: RegExp) => text.match(re)?.[1]?.trim().replace(/\s+/g, " ");

  const invoiceNo = grab(/Invoice\s*No\.?\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/]*)/);
  const invoiceDate = toIsoDate(grab(/Invoice\s*Date\s*:?\s*(\d[\d/\-.]*)/) ?? "");
  const customerRefNoRaw = grab(/Customer\s*Ref(?:erence)?\s*No\.?\s*:?\s*(.+)/);
  const customerRefNo = customerRefNoRaw
    ? customerRefNoRaw.replace(/\s*-\s*/g, "-").replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ").trim()
    : undefined;

  // Seller: the company name printed above its address (first Pvt. Ltd. line).
  const sellerName = lines.find((l) => /(PVT\.?\s*LTD|PRIVATE\s+LIMITED)/i.test(l))?.replace(/\s+/g, " ");

  const parsedLines: ParsedInvoiceLine[] = [];
  let current: ParsedInvoiceLine | null = null;
  let inTable = false;
  for (const line of lines) {
    if (/Description\s+of\s+Goods/i.test(line)) inTable = true;
    const m = inTable ? line.match(ROW_RE) : null;
    if (m) {
      const tail = parseRowTail(m[6], num(m[4]));
      if (tail) {
        // Keep the description's trailing fragment that carried the HSN search space clean.
        const description = m[2].replace(/\s+/g, " ").trim();
        current = {
          description,
          hsn: m[3],
          quantity: num(m[4]),
          uom: m[5].trim(),
          rate: tail.rate,
          gstPercent: tail.gstPercent,
          taxable: tail.taxable,
          total: tail.total,
        };
        parsedLines.push(current);
        continue;
      }
    }
    if (/^\s*Total\b/i.test(line) || /^\s*Remarks\b/i.test(line)) {
      current = null;
      inTable = false;
      continue;
    }
    // Description wraps onto the following printed lines until the next row / Total.
    if (current && inTable && /[A-Za-z]/.test(line) && !MONEY.test(line.trim())) {
      current.description = `${current.description} ${line.replace(/\s+/g, " ").trim()}`;
    }
  }

  const money = (label: RegExp) => {
    const mm = text.match(label);
    return mm ? num(mm[1]) : undefined;
  };

  return {
    invoiceNo: invoiceNo || undefined,
    invoiceDate,
    sellerName,
    customerRefNo,
    lines: parsedLines,
    taxableTotal: money(/Total\s+Amount\s+Before\s+Tax\s+([\d,]+\.\d{2})/),
    gstTotal: money(/Total\s+GST\s+([\d,]+\.\d{2})/),
    grandTotal: money(/Grand\s+Amount\s+([\d,]+\.\d{2})/) ?? money(/GST\s+Invoice\s+Total\s+([\d,]+\.\d{2})/),
  };
}

/** Strip the supplier's own leading item code ("SI0005430-RAVEL …") so names compare with the catalogue. */
function cleanDescription(desc: string): string {
  return desc.replace(/^\s*[A-Z]{1,4}\d{4,}[\-\s]*/i, "").replace(/\s+/g, " ").trim();
}

function modelTokens(desc: string): string[] {
  const found = desc.toUpperCase().match(/[A-Z]{2,}-?\d{2,}[A-Z0-9\-]*/g) ?? [];
  return [...new Set(found.map((t) => t.replace(/^-+|-+$/g, "")))].filter((t) => t.length >= 4);
}

interface Candidate {
  _id: string;
  sku: string;
  name: string;
  kind: "po" | "exact" | "model";
}

export async function matchParsedInvoice(parsed: ParsedInvoice): Promise<InvoiceMatch> {
  // ── Seller ──
  let vendor: InvoiceMatch["vendor"];
  let poLinesDetail: InvoiceMatch["poLines"] = [];
  if (parsed.sellerName) {
    const want = normText(parsed.sellerName);
    const vendors = await Vendor.find({}).select("vendorName").lean<{ _id: unknown; vendorName: string }[]>();
    const hit = vendors.find((v) => normText(v.vendorName) === want) ?? vendors.find((v) => want.includes(normText(v.vendorName)) || normText(v.vendorName).includes(want));
    if (hit) vendor = { _id: String(hit._id), vendorName: hit.vendorName };
  }

  // ── PO from Customer Ref No ──
  let purchaseOrder: InvoiceMatch["purchaseOrder"];
  let poLines: { key: string; sku?: string; name: string; ordered: number; remainingBefore: number }[] = [];
  if (parsed.customerRefNo) {
    const want = normNo(parsed.customerRefNo);
    const primary = await PrimaryOrder.find({}).select("orderNo vendor status destination project lines").populate("project", "name").lean();
    const pHit = primary.find((o) => normNo(o.orderNo) === want);
    if (pHit) {
      purchaseOrder = { _id: String(pHit._id), poNumber: pHit.orderNo, source: "primary", destination: pHit.destination, projectName: typeof pHit.project === "object" ? (pHit.project as { name?: string })?.name : undefined };
      // Already billed against this PO (an order can carry several invoices).
      const billed = new Map<string, number>();
      const invs = await VendorInvoice.find({ primaryOrder: pHit._id }).select("lines").lean();
      for (const inv of invs)
        for (const l of inv.lines ?? [])
          if (l.primaryOrderLine) billed.set(l.primaryOrderLine, (billed.get(l.primaryOrderLine) ?? 0) + (Number(l.quantity) || 0));
      poLines = (pHit.lines ?? []).map((l: IPrimaryOrderLine) => ({
        key: String(l.material),
        sku: l.productId,
        name: l.name,
        ordered: l.quantity,
        remainingBefore: Math.max(0, l.quantity - (billed.get(l.lineId) ?? 0)),
      }));
      poLinesDetail = (pHit.lines ?? []).map((l: IPrimaryOrderLine) => ({
        lineId: l.lineId,
        productId: String(l.material),
        sku: l.productId,
        name: l.name,
        quantity: l.quantity,
        receivedQty: l.quantity - Math.max(0, l.quantity - (billed.get(l.lineId) ?? 0)),
        rate: l.rate,
      }));
    } else {
      const pos = await PurchaseOrder.find({}).select("poNumber status lines").lean();
      const hit = pos.find((o) => normNo(o.poNumber) === want);
      if (hit) {
        purchaseOrder = { _id: String(hit._id), poNumber: hit.poNumber, source: "purchase" };
        poLines = (hit.lines ?? []).map((l: IPoLine) => ({
          key: String(l.product),
          sku: undefined,
          name: "",
          ordered: l.quantity,
          remainingBefore: Math.max(0, l.quantity - (l.receivedQty ?? 0)),
        }));
        poLinesDetail = (hit.lines ?? []).map((l: IPoLine) => ({
          productId: String(l.product),
          sku: undefined,
          name: "",
          quantity: l.quantity,
          receivedQty: l.receivedQty ?? 0,
          rate: l.rate,
        }));
      }
    }
  }

  // Catalogue lookups, only when the direct PO/exact hits miss.
  const materials = await Material.find({}).select("productId name modelNo make").lean();
  const products = await Product.find({ isDeleted: { $ne: true } }).select("sku name modelNumber brand").lean();
  const matByName = new Map(materials.map((m) => [normText(m.name), m]));
  const prodByName = new Map(products.map((p) => [normText(p.name), p]));

  const invoicedByPoKey = new Map<string, number>();
  const lines: MatchedInvoiceLine[] = parsed.lines.map((l) => {
    const desc = cleanDescription(l.description);
    const want = normText(desc);
    let cand: Candidate | undefined;

    // 1) The PO's own lines — the strongest signal (same item, same wording).
    const poLine = poLines.find((pl) => normText(pl.name) === want);
    if (poLine) {
      // Resolve the catalogue id behind the PO line (Material for logistics, Product for a plain PO).
      const mat = normText(poLine.name) ? matByName.get(normText(poLine.name)) : undefined;
      const prod = mat ? undefined : prodByName.get(normText(poLine.name));
      const hit = mat ?? prod;
      cand = hit
        ? { _id: String(hit._id), sku: poLine.sku ?? ("sku" in hit ? hit.sku : "productId" in hit ? hit.productId : ""), name: poLine.name, kind: "po" }
        : undefined;
      if (cand) invoicedByPoKey.set(poLine.key, (invoicedByPoKey.get(poLine.key) ?? 0) + l.quantity);
    }
    // 2) Exact catalogue name.
    if (!cand) {
      const mat = matByName.get(want);
      const prod = mat ? undefined : prodByName.get(want);
      const hit = mat ?? prod;
      if (hit)
        cand = { _id: String(hit._id), sku: "sku" in hit ? hit.sku : hit.productId, name: hit.name, kind: "exact" };
    }
    // 3) Model number mentioned in the description (e.g. "RE-326 2SL", "RE-102").
    if (!cand) {
      for (const tok of modelTokens(desc)) {
        const nt = normText(tok);
        const mat = materials.find((mm) => normText(mm.modelNo ?? "") === nt || normText(mm.name).includes(nt));
        if (mat) {
          cand = { _id: String(mat._id), sku: mat.productId, name: mat.name, kind: "model" };
          break;
        }
        const prod = products.find((pp) => normText(pp.modelNumber ?? "") === nt || normText(pp.name).includes(nt));
        if (prod) {
          cand = { _id: String(prod._id), sku: prod.sku, name: prod.name, kind: "model" };
          break;
        }
      }
    }

    return {
      ...l,
      description: desc,
      productId: cand?._id,
      sku: cand?.sku,
      matchedName: cand?.name,
      matchKind: cand?.kind ?? "none",
      itemModel: cand ? (materials.some((mm) => String(mm._id) === cand!._id) ? "Material" : "Product") : undefined,
    };
  });

  // PO-line names for plain PurchaseOrders (catalogue names), for the shortage table.
  if (purchaseOrder?.source === "purchase" && poLines.length) {
    const byId = new Map(products.map((p) => [String(p._id), p]));
    for (const pl of poLines) {
      const p = byId.get(pl.key);
      if (p) {
        pl.name = p.name;
        pl.sku = p.sku;
        const d = poLinesDetail.find((x) => x.productId === pl.key);
        if (d) {
          d.name = p.name;
          d.sku = p.sku;
        }
      }
    }
    // Attribute invoiced quantities to PO lines by product.
    for (const l of lines) if (l.productId) invoicedByPoKey.set(l.productId, (invoicedByPoKey.get(l.productId) ?? 0) + l.quantity);
  }

  const shortage: PoShortageLine[] = poLines.map((pl) => {
    const invoicedQty = invoicedByPoKey.get(pl.key) ?? 0;
    return {
      sku: pl.sku,
      name: pl.name,
      ordered: pl.ordered,
      remainingBefore: pl.remainingBefore,
      invoicedQty,
      shortQty: Math.max(0, pl.remainingBefore - invoicedQty),
      excessQty: Math.max(0, invoicedQty - pl.remainingBefore),
    };
  });

  return {
    vendor,
    purchaseOrder,
    poLines: poLinesDetail,
    lines,
    shortage,
    shortItemCount: shortage.filter((s) => s.shortQty > 0).length,
  };
}
