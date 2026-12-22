import { extractPdfPages, linesFromPages, parseGenericInvoiceLines, type PositionedLine } from "./invoice-pdf-table";
import { Vendor } from "@/server/models/vendor";
import { PurchaseOrder, type IPoLine } from "@/server/models/purchase-order";
import { PrimaryOrder, type IPrimaryOrderLine } from "@/server/models/primary-order";
import { Product } from "@/server/models/product";
import { Material } from "@/server/models/material";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { reconcilePo, type PoLineStatus } from "@/lib/po-reconcile";
import { ItemAlias } from "@/server/models/item-alias";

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
  discPercent?: number;
  taxable: number;
  total: number;
}

export interface ParsedInvoice {
  invoiceNo?: string;
  invoiceDate?: string; // ISO date
  sellerName?: string;
  customerRefNo?: string;
  challanNo?: string;
  lines: ParsedInvoiceLine[];
  taxableTotal?: number;
  gstTotal?: number;
  grandTotal?: number;
  /** Cross-check failures the confirmer must look at — parsing never silently guesses past these. */
  warnings?: string[];
}

export interface MatchedInvoiceLine extends ParsedInvoiceLine {
  productId?: string; // catalogue _id when matched
  itemModel?: "Product" | "Material";
  sku?: string;
  matchedName?: string;
  matchKind?: "alias" | "po" | "exact" | "model" | "fuzzy" | "none";
}

export interface PoShortageLine {
  sku?: string;
  name: string;
  ordered: number;
  remainingBefore: number;
  invoicedQty: number; // quantity this bill sends against the line
  shortQty: number; // still outstanding after this bill (remainingBefore - invoicedQty, min 0)
  excessQty: number; // billed beyond the outstanding balance
  status?: PoLineStatus; // not_sent | partial | full | already_complete
}

export interface InvoiceMatch {
  vendor?: { _id: string; vendorName: string };
  purchaseOrder?: { _id: string; poNumber: string; source: "purchase" | "primary"; destination?: string; projectName?: string };
  /** The matched PO's lines in picker shape, so the capture form can select it straight away. */
  poLines: { lineId?: string; productId: string; sku?: string; name: string; quantity: number; receivedQty: number; rate: number }[];
  lines: MatchedInvoiceLine[];
  shortage: PoShortageLine[];
  shortItemCount: number;
  /** Whether the PO comparison can be trusted as-is; `issues` lists everything that stops it. */
  reconciliation?: { verified: boolean; issues: string[] };
}

const num = (s: string) => Number(s.replace(/,/g, ""));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** PO numbers arrive as "DIPL- 264 /26-27"; stored as "DIPL - 264/26-27". Compare space-free. */
const normNo = (s: string) => s.toUpperCase().replace(/\s+/g, "");

/** "241/26-27" (flat bills) vs stored "DIPL-241/26-27": same trailing serial + financial year. */
const trailingSeq = (s: string) => normNo(s).match(/(\d+)\/(\d\d-\d\d)$/)?.slice(1).join("/");
export const samePoRef = (a: string, b: string) => normNo(a) === normNo(b) || (trailingSeq(a) !== undefined && trailingSeq(a) === trailingSeq(b));
const normText = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The key a bill's wording is remembered under (same normalisation the matcher uses). */
export const aliasKeyOf = normText;

/**
 * Remember what this supplier's bill called each item, from lines a person confirmed.
 * Only runs for lines whose printed wording differs from the catalogue item's own name, and never throws.
 */
export async function learnAliases(
  vendor: string,
  lines: { product?: string; itemModel: "Product" | "Material"; billText?: string }[]
) {
  try {
    for (const l of lines) {
      const text = typeof l.billText === "string" ? l.billText.trim().slice(0, 300) : "";
      const key = aliasKeyOf(text);
      if (!key || !l.product) continue;
      await ItemAlias.updateOne(
        { vendor, aliasKey: key },
        { $set: { billText: text, item: l.product, itemModel: l.itemModel, lastUsedAt: new Date() }, $inc: { uses: 1 } },
        { upsert: true }
      );
    }
  } catch {
    // Learning is a convenience; a failure must never block saving the invoice.
  }
}

/** Extract text lines (top-to-bottom) from a PDF buffer, grouping items that sit on the same visual row. */
export async function extractPdfLines(buffer: Buffer): Promise<string[]> {
  return linesFromPages(await extractPdfPages(buffer));
}

export { extractPdfPages, linesFromPages };

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "22/12/2026" → "2026-12-22"; also DD-MM-YYYY and "22-Dec-26" / "22 Dec 2026". */
function toIsoDate(s: string): string | undefined {
  const m = s.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (m) {
    const [, d, mo, y] = m;
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  const named = s.match(/(\d{1,2})[\s\-.]+([A-Za-z]{3,9})[\s\-.]+(\d{2,4})/);
  if (named) {
    const mon = MONTHS.indexOf(named[2].slice(0, 3).toUpperCase());
    if (mon >= 0) {
      const y = named[3].length === 2 ? `20${named[3]}` : named[3];
      return `${y}-${String(mon + 1).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
    }
  }
  return undefined;
}

const MONEY = /^-?[\d,]+\.\d{2}$/;

const isDateTok = (t: string) => /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}$/.test(t) || /^\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4}$/.test(t);
/** Something that reads like a document number (invoice / challan): has a digit, isn't a date or a label word. */
const isDocNo = (t: string) =>
  /\d/.test(t) && !isDateTok(t) && !/^(DATE|DATED|NO|NOTE|DELIVERY|INVOICE)$/i.test(t) && t.replace(/[^0-9]/g, "").length >= 2;

/**
 * The value printed next to a label, or on one of the following rows when the
 * table prints labels and values as separate lines (e.g. "Invoice No. Dated" on
 * one row, "702/26-27 22-Dec-26" below it).
 */
function nearbyValue(lines: string[], labelRe: RegExp, accept: (t: string) => boolean): string | undefined {
  const tokensOf = (s: string) => s.match(/[A-Za-z0-9][A-Za-z0-9\-/.]*/g) ?? [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(labelRe);
    if (!m) continue;
    for (const t of tokensOf(lines[i].slice((m.index ?? 0) + m[0].length))) if (accept(t)) return t;
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++)
      for (const t of tokensOf(lines[j])) if (accept(t)) return t;
  }
  return undefined;
}

/**
 * A goods-table row, e.g.
 * "1 SI0005430- RAVEL 85.31.1020 6.00 Nos 535.00 0.00 3210.00 9.00 288.90 9.00 288.90 3787.80"
 * = Sr, description…, HSN, Qty, UOM, Rate, Disc%, Taxable, CGST%+Amt, SGST%+Amt, Total.
 * Inter-state bills print IGST instead (one rate+amount pair) — handled by
 * falling back to the GST rate implied by (total − taxable).
 */
const ROW_RE = /^\s*(\d+)\s+(.+?)\s+(\d{2,8}(?:\.\d{1,4})*)\s+([\d,]+(?:\.\d+)?)\s+([A-Za-z]{1,5}(?:\s?[A-Za-z]{0,3})?)\s+(.*)$/;

/** Flat-format row (e.g. Surya): "1 80 MM VALVE 85311020 4/NOS 13650.00 54600.00" — qty/UOM slashed, only Rate + Amount. */
const ROW_RE_SLASH_QTY = /^\s*(\d+)\s+(.+?)\s+(\d{2,8}(?:\.\d{1,4})*)\s+([\d,]+(?:\.\d+)?)\s*\/\s*([A-Za-z]{1,6})\s+(.*)$/;

interface RowTail {
  rate: number;
  gstPercent: number;
  disc: number;
  taxable: number;
  total: number;
}

function parseRowTail(tail: string, quantity: number): RowTail | null {
  const nums = tail.trim().split(/\s+/).filter((t) => MONEY.test(t) || /^\d+\.\d+$/.test(t)).map(num);
  // Flat bills print only Rate + Amount — GST is in the summary table, filled in by the caller.
  if (nums.length === 2) return { rate: nums[0], gstPercent: 0, disc: 0, taxable: nums[1], total: nums[1] };
  if (nums.length < 4) return null;
  const rate = nums[0];
  const taxable = nums.find((n) => Math.abs(n - r2(quantity * rate)) < 0.02 * Math.max(1, quantity)) ?? nums[2];
  const total = nums[nums.length - 1];
  // CGST% + SGST% when the bill prints both pairs (9 + 9 = 18).
  const ti = nums.indexOf(taxable);
  let gstPercent = 0;
  if (ti >= 0 && nums.length >= ti + 5) gstPercent = nums[ti + 1] + nums[ti + 3];
  if (!gstPercent && taxable > 0 && total > taxable) gstPercent = r2(((total - taxable) / taxable) * 100);
  return { rate, gstPercent, disc: nums[1] ?? 0, taxable, total };
}

export function parseSupplierInvoice(lines: string[], pages?: PositionedLine[][]): ParsedInvoice {
  const text = lines.join("\n");
  const grab = (re: RegExp) => text.match(re)?.[1]?.trim().replace(/\s+/g, " ");

  // The number must contain a digit: some layouts print "Invoice No." and its value on
  // separate visual rows, so the next word can be a label ("Dated") rather than the number.
  // Prefer a token with a separator ("702/26-27") over a bare number, so a phone/GSTIN
  // printed nearby is never mistaken for the invoice number.
  const invoiceNo =
    grab(/Invoice\s*(?:No\.?|Number|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/]*\d[A-Za-z0-9\-/]*)/i) ??
    nearbyValue(lines, /Invoice\s*(?:No\.?|Number|#)/i, (t) => isDocNo(t) && /[\/\-]/.test(t)) ??
    nearbyValue(lines, /Invoice\s*(?:No\.?|Number|#)/i, isDocNo);
  // Invoice date: explicit "Invoice Date", then a date token near the number/label
  // (accepts 22/12/2026 and 22-Dec-26 alike).
  let invoiceDate = toIsoDate(grab(/Invoice\s*Date\s*:?\s*(\d[\d/\-.]*)/) ?? "");
  if (!invoiceDate) {
    const t = nearbyValue(lines, /Invoice\s*Date|Dated|Invoice\s*No\.?/i, isDateTok);
    if (t) invoiceDate = toIsoDate(t);
  }
  // PO reference: Cavitak prints "Customer Ref No: DIPL- 264 /26-27"; flat bills print "PO No: 241/26-27".
  // "PO No:", "PO.NO.DIPL-267/26-27" and "Buyer's Order No." all name the buyer's PO.
  const customerRefNoRaw =
    grab(/Customer\s*Ref(?:erence)?\s*No\.?\s*:?\s*(.+)/) ??
    grab(/PO[.\s]*NO\.?[.\s:]*([A-Za-z0-9][A-Za-z0-9\-/]*)/i) ??
    grab(/Buyer'?s?\s*Order\s*No\.?\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/]*)/i) ??
    grab(/\bYour\s*Ref\.?\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/]*)/i) ??
    grab(/Customer\s*Order\s*(?:No\.?)?\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/]*)/i);
  const customerRefNo = customerRefNoRaw
    ? customerRefNoRaw.replace(/\s*-\s*/g, "-").replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ").trim()
    : undefined;
  const challanNo =
    nearbyValue(lines, /Challan\s*No\.?|Dispatch\s*Doc\.?\s*No\.?/i, (t) => isDocNo(t) && /[\/\-]/.test(t)) ??
    nearbyValue(lines, /Challan\s*No\.?|Dispatch\s*Doc\.?\s*No\.?/i, isDocNo);

  // Seller: bottom "Firm Name:" block first, then a Pvt. Ltd. line, then any company-shaped header line.
  const sellerName =
    grab(/Firm\s*Name\s*:?\s*(.+)/i) ??
    lines.find((l) => /(PVT\.?\s*LTD|PRIVATE\s+LIMITED)/i.test(l))?.replace(/\s+/g, " ") ??
    lines.find(
      (l) =>
        /\b(ENTERPRISES?|TRADERS|INDUSTRIES|CORPORATION|SERVICES|SOLUTIONS|SUPPLIERS?|AGENCIES|COMPANY)\b/i.test(l) &&
        !/For,|Bank|Branch|Consignee|Buyer|Ship\s*to|Bill\s*to/i.test(l)
    )?.replace(/\s+/g, " ") ??
    grab(/For,\s*([A-Za-z][A-Za-z .&]{2,50})/);

  const parsedLines: ParsedInvoiceLine[] = [];
  let current: ParsedInvoiceLine | null = null;
  let inTable = false;
  for (const line of lines) {
    if (/Description\s+of\s+Goods/i.test(line) || (/DESCRIPTION/i.test(line) && /QTY|QUANTITY/i.test(line))) inTable = true;
    const m = inTable ? (line.match(ROW_RE) ?? line.match(ROW_RE_SLASH_QTY)) : null;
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
          discPercent: tail.disc > 0 ? tail.disc : undefined,
          taxable: tail.taxable,
          total: tail.total,
        };
        parsedLines.push(current);
        continue;
      }
    }
    if (/^\s*(Total\b|Remarks\b|Page\s*:|Rupees\b|Taxable|SGST|CGST|IGST|Output\s+(CGST|SGST|IGST)|G\.?\s*TOTAL|Grand\s+Total|Amount\s+Chargeable|SITE\s*:|Terms\s*&)/i.test(line)) {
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

  const taxableTotal =
    money(/Total\s+Amount\s+Before\s+Tax\s+([\d,]+\.\d{2})/) ?? money(/Taxable\s+Amount\s+([\d,]+\.\d{2})/);
  const gstTotal = money(/Total\s+GST\s+([\d,]+\.\d{2})/);
  const grandTotal =
    money(/Grand\s+Amount\s+([\d,]+\.\d{2})/) ??
    money(/GST\s+Invoice\s+Total\s+([\d,]+\.\d{2})/) ??
    money(/G\.?\sTOTAL\s+([\d,]+\.\d{2})/) ??
    // "Total 31.00 Nos ₹ 19,116.00" on the goods table's footer row.
    money(/Total\s+[\d.,]+\s+[A-Za-z]{1,6}\s+₹?\s*([\d,]+\.\d{2})/);

  // GST for the whole bill, from whatever the summary prints:
  //   "18% GST" (one slab), "CGST 9% + SGST 9%" (split), else implied by total vs taxable.
  const pcts = [...text.matchAll(/(?:C|S|I)?GST\s*(\d+(?:\.\d+)?)\s*%/gi)].map((m) => Number(m[1]));
  const cgstPct = Number(text.match(/CGST\s*(\d+(?:\.\d+)?)\s*%/i)?.[1] ?? NaN);
  const sgstPct = Number(text.match(/SGST\s*(\d+(?:\.\d+)?)\s*%/i)?.[1] ?? NaN);
  const impliedGst = taxableTotal && grandTotal && taxableTotal > 0 ? r2(((grandTotal - taxableTotal) / taxableTotal) * 100) : NaN;
  const STANDARD_SLABS = [0, 5, 12, 18, 28];
  const nearestSlab = Number.isFinite(impliedGst) ? STANDARD_SLABS.find((s) => Math.abs(s - impliedGst) <= 0.5) : undefined;
  const billGstPercent =
    Number.isFinite(cgstPct) && Number.isFinite(sgstPct)
      ? r2(cgstPct + sgstPct)
      : nearestSlab !== undefined
        ? nearestSlab
        : pcts.length
          ? Math.max(...pcts)
          : Number.isFinite(impliedGst)
            ? impliedGst
            : 0;
  const applyBillGst = (ls: ParsedInvoiceLine[]) => {
    if (billGstPercent <= 0) return;
    for (const l of ls)
      if (!l.gstPercent) {
        l.gstPercent = billGstPercent;
        l.total = r2(l.taxable * (1 + billGstPercent / 100));
      }
  };
  applyBillGst(parsedLines);

  // Generic positioned-table fallback for layouts the tuned parsers don't know.
  // Used when they found nothing, or when their lines don't add up to the printed
  // taxable total but the generic reading does.
  const warnings: string[] = [];
  let finalLines = parsedLines;
  let usedGeneric = false;
  if (pages) {
    const generic = parseGenericInvoiceLines(pages);
    if (generic && generic.lines.length) {
      const sumOf = (ls: ParsedInvoiceLine[]) => r2(ls.reduce((s, l) => s + l.taxable, 0));
      const mismatch = (ls: ParsedInvoiceLine[]) =>
        taxableTotal ? Math.abs(sumOf(ls) - taxableTotal) : ls.length === 0 ? Infinity : 0;
      const specMismatch = mismatch(parsedLines);
      const genMismatch = mismatch(generic.lines);
      const tol = Math.max(2, (taxableTotal ?? 0) * 0.01);
      if (parsedLines.length === 0 || (specMismatch > tol && genMismatch < specMismatch)) {
        applyBillGst(generic.lines);
        finalLines = generic.lines;
        usedGeneric = true;
        warnings.push(...generic.warnings);
      }
    }
  }

  // Cross-checks: Qty × Rate (after discount) vs the printed amount, and lines vs printed total.
  if (!usedGeneric)
    finalLines.forEach((l, i) => {
      const expected = r2(l.quantity * l.rate * (1 - (l.discPercent ?? 0) / 100));
      if (Math.abs(expected - l.taxable) > Math.max(2, l.taxable * 0.02))
        warnings.push(
          `Line ${i + 1} (${l.description.slice(0, 40)}): Qty × Rate = ₹${expected.toLocaleString("en-IN")} but Amount = ₹${l.taxable.toLocaleString("en-IN")} — please verify the rate.`
        );
    });
  if (finalLines.length && taxableTotal) {
    const sum = r2(finalLines.reduce((s, l) => s + l.taxable, 0));
    if (Math.abs(sum - taxableTotal) > Math.max(2, taxableTotal * 0.01))
      warnings.push(`Item amounts add to ₹${sum.toLocaleString("en-IN")} but the bill shows Taxable ₹${taxableTotal.toLocaleString("en-IN")} — please verify the lines.`);
  }
  if (!finalLines.length) warnings.push("No item lines could be read from the table — please enter them manually.");

  return {
    invoiceNo: invoiceNo || undefined,
    invoiceDate,
    sellerName,
    customerRefNo,
    challanNo,
    lines: finalLines,
    taxableTotal,
    gstTotal,
    grandTotal,
    warnings: warnings.length ? warnings : undefined,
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

const MATCH_STOP = new Set(["THE", "AND", "OF", "WITH", "FOR", "TO", "IN", "ON", "A", "AN", "TYPE", "COMPLETE", "SET", "MADE", "MAKE", "APPROVAL", "MARK", "SUPPLY", "BASE"]);

function matchTokens(s: string): Set<string> {
  return new Set(
    normText(s)
      .split(" ")
      .filter((t) => t.length > 1 && !MATCH_STOP.has(t))
  );
}

/** Number+unit pairs ("6KG", "9LTR", "80MM") — when both sides state one, they must agree. */
function measureTokens(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of normText(s).matchAll(/(\d+(?:\.\d+)?)\s*(KG|LTR|LTRS|LITRE|L|MM|CM|MTR|INCH|NOS|PCS|SET|HP|V|W)\b/g)) out.add(`${Number(m[1])}${m[2]}`);
  return out;
}

/**
 * How well a catalogue name covers an invoice description (0..1): share of the
 * catalogue's words that appear in the bill. Measures ("6KG" vs "4KG") must
 * agree, so a 6 KG extinguisher can never match the 4 KG SKU.
 */
function nameScore(catalogue: string, description: string): number {
  const cat = matchTokens(catalogue);
  const inv = matchTokens(description);
  if (cat.size === 0) return 0;
  const catM = measureTokens(catalogue);
  const invM = measureTokens(description);
  if (catM.size && invM.size && ![...catM].some((m) => invM.has(m))) return 0;
  let hit = 0;
  for (const t of cat) if (inv.has(t)) hit++;
  return hit / cat.size;
}

/** Minimum catalogue coverage to accept a fuzzy match, and the runner-up margin it must beat. */
const FUZZY_MIN = 0.6;
const FUZZY_MARGIN = 0.15;

function bestFuzzy<T extends { name: string }>(items: T[], description: string, nameOf: (i: T) => string = (i) => i.name): T | undefined {
  const scored = items
    .map((i) => ({ i, s: nameScore(nameOf(i), description) }))
    .filter((x) => x.s >= FUZZY_MIN)
    .sort((a, b) => b.s - a.s);
  if (!scored.length) return undefined;
  if (scored[1] && scored[0].s - scored[1].s < FUZZY_MARGIN) return undefined; // ambiguous — let the user pick
  return scored[0].i;
}

interface Candidate {
  _id: string;
  sku: string;
  name: string;
  kind: "alias" | "po" | "exact" | "model" | "fuzzy";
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
    const pHit = primary.find((o) => samePoRef(o.orderNo, want));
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
      const hit = pos.find((o) => samePoRef(o.poNumber, want));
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
  const materials = await Material.find({}).select("productId name modelNo make size").lean();
  const products = await Product.find({ isDeleted: { $ne: true } }).select("sku name modelNumber brand").lean();
  const matByName = new Map(materials.map((m) => [normText(m.name), m]));
  const prodByName = new Map(products.map((p) => [normText(p.name), p]));

  const aliasRows = vendor ? await ItemAlias.find({ vendor: vendor._id }).select("aliasKey item").lean<{ aliasKey: string; item: unknown }[]>() : [];
  const aliasByKey = new Map(aliasRows.map((a) => [a.aliasKey, { item: String(a.item) }]));

  const lines: MatchedInvoiceLine[] = parsed.lines.map((l) => {
    const desc = cleanDescription(l.description);
    const want = normText(desc);
    let cand: Candidate | undefined;

    // 1) The PO's own lines — the strongest signal (same item, same wording).
    // 0) What this supplier's bills have called this item before, confirmed by a person.
    const aliased = vendor ? aliasByKey.get(want) : undefined;
    if (aliased) {
      const mat = materials.find((mm) => String(mm._id) === aliased.item);
      const prod = mat ? undefined : products.find((pp) => String(pp._id) === aliased.item);
      const hit = mat ?? prod;
      if (hit) cand = { _id: String(hit._id), sku: "sku" in hit ? hit.sku : hit.productId, name: hit.name, kind: "alias" };
    }
    const poLine = cand ? undefined : poLines.find((pl) => normText(pl.name) === want);
    if (poLine) {
      // Resolve the catalogue id behind the PO line (Material for logistics, Product for a plain PO).
      const mat = normText(poLine.name) ? matByName.get(normText(poLine.name)) : undefined;
      const prod = mat ? undefined : prodByName.get(normText(poLine.name));
      const hit = mat ?? prod;
      cand = hit
        ? { _id: String(hit._id), sku: poLine.sku ?? ("sku" in hit ? hit.sku : "productId" in hit ? hit.productId : ""), name: poLine.name, kind: "po" }
        : undefined;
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
    // 4) Wording differs but the item is the same ("6 KG ABC FIRE / EXTINGUISHER COMPLETE SET"
    // vs catalogue "Extinguisher Fire ABC type 6 KG") — token overlap with a measure guard.
    if (!cand) {
      // Size/make carry the distinguishing detail for many items ("6 KG" is in `size`, not `name`).
      const mat = bestFuzzy(materials, desc, (m) => `${m.name} ${m.size ?? ""} ${m.make ?? ""} ${m.modelNo ?? ""}`);
      const prod = mat ? undefined : bestFuzzy(products, desc, (p) => `${p.name} ${p.modelNumber ?? ""} ${p.brand ?? ""}`);
      const hit = mat ?? prod;
      if (hit)
        cand = { _id: String(hit._id), sku: "sku" in hit ? hit.sku : hit.productId, name: hit.name, kind: "fuzzy" };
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
  }

  // Every bill line goes against the PO lines for its own item, in PO order, never past their balance.
  const recon = purchaseOrder
    ? reconcilePo(
        poLines.map((pl) => ({ key: pl.key, productId: pl.key, sku: pl.sku, name: pl.name, ordered: pl.ordered, remainingBefore: pl.remainingBefore })),
        lines.map((l) => ({ productId: l.productId, quantity: l.quantity }))
      )
    : undefined;

  const shortage: PoShortageLine[] = recon
    ? recon.rows.map((r) => ({
        sku: r.sku,
        name: r.name,
        ordered: r.ordered,
        remainingBefore: r.remainingBefore,
        invoicedQty: r.billedQty,
        shortQty: r.remainingAfter,
        excessQty: r.excessQty,
        status: r.status,
      }))
    : [];

  // Anything the PO comparison cannot account for is listed, so nothing reads as "verified" by accident.
  const issues: string[] = [];
  if (recon) {
    if (recon.noItem.length)
      issues.push(`${recon.noItem.length} bill line(s) have no item picked — pick the item so the PO status is complete.`);
    if (recon.unlinked.length)
      issues.push(
        `${recon.unlinked.length} bill line(s) are for items not on PO ${purchaseOrder?.poNumber ?? ""}: ${recon.unlinked
          .map((i) => lines[i].description.slice(0, 40))
          .join("; ")}`
      );
    if (recon.badQty.length) issues.push(`${recon.badQty.length} bill line(s) have a zero or unreadable quantity.`);
    for (const r of recon.rows)
      if (r.excessQty > 0) issues.push(`${r.name || r.sku || "An item"} is billed ${r.excessQty} over the PO balance.`);
    if (parsed.warnings?.length) issues.push("The bill's own cross-checks flagged problems (see warnings above).");
  }

  return {
    vendor,
    purchaseOrder,
    poLines: poLinesDetail,
    lines,
    shortage,
    shortItemCount: shortage.filter((s) => s.shortQty > 0).length,
    reconciliation: recon ? { verified: issues.length === 0, issues } : undefined,
  };
}
