import { extractPdfPages, linesFromPages, isCharge, isSummaryRow, parseGenericInvoiceLines, type PositionedLine } from "./invoice-pdf-table";
import { readInvoiceHeader } from "./invoice-header";

/**
 * Supplier-invoice PDF reading (Cavitak "TAX INVOICE" format and close
 * variants): pulls the invoice header and the goods table out of the PDF
 * text. invoice-ai.ts improves on this reading, and invoice-match.ts ties it to
 * the supplier, PO and catalogue.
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
  /** Freight, loading and the like: part of the bill, but not stock. */
  charges?: { name: string; amount: number }[];
  /** Cross-check failures the confirmer must look at — parsing never silently guesses past these. */
  warnings?: string[];
}

const num = (s: string) => Number(s.replace(/,/g, ""));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Extract text lines (top-to-bottom) from a PDF buffer, grouping items that sit on the same visual row. */
export async function extractPdfLines(buffer: Buffer): Promise<string[]> {
  return linesFromPages(await extractPdfPages(buffer));
}

export { extractPdfPages, linesFromPages };

const MONEY = /^-?[\d,]+\.\d{2}$/;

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
  const { invoiceNo, invoiceDate, sellerName, customerRefNo, challanNo } = readInvoiceHeader(lines);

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
    if (/^\s*(Total\b|Remarks\b|Page\s*:|Rupees\b|Taxable|SGST|CGST|IGST|Output\s+(CGST|SGST|IGST)|G\.?\s*TOTAL|Grand\s+Total|Amount\s+Chargeable|SITE\s*:|Terms\s*&)/i.test(line) || isSummaryRow(line)) {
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

  // Freight printed as a numbered row is a charge, not an item to receive.
  const charges = finalLines.filter((l) => isCharge(l.description)).map((l) => ({ name: l.description, amount: l.taxable }));
  finalLines = finalLines.filter((l) => !isCharge(l.description));

  return {
    invoiceNo,
    invoiceDate,
    sellerName,
    customerRefNo,
    challanNo,
    lines: finalLines,
    charges: charges.length ? charges : undefined,
    taxableTotal,
    gstTotal,
    grandTotal,
    warnings: warnings.length ? warnings : undefined,
  };
}

