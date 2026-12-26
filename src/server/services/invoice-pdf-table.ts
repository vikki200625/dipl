import type { ParsedInvoiceLine } from "./invoice-pdf";

/**
 * Format-independent invoice table reading: extract positioned text items,
 * find the goods-table header row, map columns by x-position and read rows
 * under it. Works for any born-digital invoice layout (any column order,
 * qty as "4", "4.00" or "4/NOS", with or without HSN/UOM/discount columns).
 * Rows are validated against Qty × Rate; mismatches come back as warnings
 * instead of silently wrong numbers. Scanned-image PDFs have no text items
 * at all — callers reject those honestly rather than guessing.
 */

export interface PositionedItem {
  x: number;
  centerX: number;
  text: string;
}

export interface PositionedLine {
  y: number;
  items: PositionedItem[];
  text: string;
}

type Role = "desc" | "hsn" | "qty" | "uom" | "rate" | "disc" | "amount" | "cgst" | "sgst" | "igst" | "gstpct";

const r2 = (n: number) => Math.round(n * 100) / 100;
const firstNumber = (s: string) => {
  const m = s.replace(/₹/g, " ").match(/-?[\d,]+(?:\.\d+)?/);
  return m ? Number(m[0].replace(/,/g, "")) : NaN;
};

/** Extract positioned text lines per page (items clustered onto visual rows). */
export async function extractPdfPages(buffer: Buffer): Promise<PositionedLine[][]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Hand pdf.js its worker code directly. Left alone it looks for pdf.worker.mjs on disk at run time, and a
  // deployed build that traces only statically imported files does not ship it — the PDF then fails to open
  // on the live site even though it opens fine locally.
  const g = globalThis as { pdfjsWorker?: unknown };
  // @ts-expect-error -- the worker module ships without type declarations
  if (!g.pdfjsWorker) g.pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableFontFace: true }).promise;
  const pages: PositionedLine[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    type Raw = { x: number; y: number; w: number; s: string };
    const items: Raw[] = [];
    for (const it of tc.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      items.push({ x: it.transform[4], y: it.transform[5], w: it.width ?? 0, s: it.str });
    }
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: Raw[][] = [];
    for (const it of items) {
      const row = rows.find((r) => Math.abs(r[0].y - it.y) <= 3);
      if (row) row.push(it);
      else rows.push([it]);
    }
    rows.sort((a, b) => b[0].y - a[0].y);
    pages.push(
      rows
        .map((row) => {
          const positioned = row
            .sort((a, b) => a.x - b.x)
            .map((i) => ({ x: i.x, centerX: i.x + i.w / 2, text: i.s }));
          return { y: row[0].y, items: positioned, text: positioned.map((i) => i.text).join(" ").replace(/\s+/g, " ").trim() };
        })
        .filter((l) => l.text)
    );
  }
  return pages;
}

/** Plain text lines (the flat view the tuned parsers consume). */
export function linesFromPages(pages: PositionedLine[][]): string[] {
  return pages.flat().map((l) => l.text);
}

function classifyHeaderItem(text: string): Role | null {
  const t = text.toUpperCase().replace(/[.:]+$/g, "").trim();
  if (/\bCGST\b/.test(t)) return "cgst";
  if (/SGST/.test(t)) return "sgst";
  if (/IGST/.test(t)) return "igst";
  if (/DISCOUNT|DISC\.?/.test(t)) return "disc";
  if (/HSN|SAC/.test(t)) return "hsn";
  if ((/TAX|GST/.test(t) && /RATE|%/.test(t)) || t === "GST" || t === "TAX%") return "gstpct";
  if (/DESCRIPTION|PARTICULARS/.test(t) || t === "ITEM" || /ITEM\s+(NAME|DESCRIPTION)/.test(t) || t === "MATERIAL" || t === "GOODS" || /GOODS\s*\/\s*SERVICES/.test(t)) return "desc";
  if (/QTY|QUANTITY/.test(t)) return "qty";
  if (/UNIT\s*PRICE/.test(t) || t === "RATE" || t === "PRICE" || /RATE\s*(\[|\(|INR)/.test(t)) return "rate";
  if (t === "UOM" || t === "UNIT") return "uom";
  if (/AMOUNT|VALUE/.test(t) || t === "TOTAL") return "amount";
  return null;
}

const STOP_RE = /^\s*(Total\b|Sub\s*Total|Remarks\b|Page\s*:|Rupees\b|Taxable|SGST|CGST|IGST|G\.?\s*TOTAL|Grand\s+Total|SITE\s*:|Terms\s*&|Amount\s+in\s+Words)/i;

interface Column {
  role: Role;
  center: number;
}

function findHeader(pages: PositionedLine[][]): { page: number; line: number; columns: Column[] } | null {
  for (let p = 0; p < pages.length; p++) {
    const lines = pages[p];
    for (let i = 0; i < lines.length; i++) {
      const roles = new Map<Role, number>(); // role -> median center, filled from the header band below
      const has = (r: Role) => lines[i].items.some((it) => classifyHeaderItem(it.text) === r);
      if (!(has("desc") && has("qty") && (has("rate") || has("amount")))) continue;
      // Header labels often wrap over 2-3 printed lines — gather the band around the candidate row.
      const centers = new Map<Role, number[]>();
      for (const l of lines) {
        if (Math.abs(l.y - lines[i].y) > 50) continue;
        for (const it of l.items) {
          const role = classifyHeaderItem(it.text);
          if (!role) continue;
          if (!centers.has(role)) centers.set(role, []);
          centers.get(role)!.push(it.centerX);
        }
      }
      for (const [role, xs] of centers) {
        xs.sort((a, b) => a - b);
        roles.set(role, xs[Math.floor(xs.length / 2)]);
      }
      if (!roles.has("desc") || !roles.has("qty")) continue;
      const columns: Column[] = [...roles.entries()].map(([role, center]) => ({ role, center })).sort((a, b) => a.center - b.center);
      return { page: p, line: i, columns };
    }
  }
  return null;
}

function cellsOf(line: PositionedLine, columns: Column[]): Map<Role, string> {
  const bounds = columns.map((c, idx) => ({
    role: c.role,
    lo: idx === 0 ? -Infinity : (columns[idx - 1].center + c.center) / 2,
    hi: idx === columns.length - 1 ? Infinity : (c.center + columns[idx + 1].center) / 2,
  }));
  const cells = new Map<Role, string[]>();
  for (const it of line.items) {
    const col = bounds.find((b) => it.centerX >= b.lo && it.centerX < b.hi);
    if (!col) continue;
    if (!cells.has(col.role)) cells.set(col.role, []);
    cells.get(col.role)!.push(it.text);
  }
  const out = new Map<Role, string>();
  for (const [role, parts] of cells) out.set(role, parts.join(" ").replace(/\s+/g, " ").trim());
  return out;
}

/** Freight, loading and the like: billed, but never stock. */
export const isCharge = (description: string) =>
  /^\W*(?:(?:to|add|less)\s*:?\s*)?(?:tran?s?ports?(?:ation)?|freight|loading|unloading|packing|packaging|forwarding|cartage|courier|octroi|insurance|handling|delivery|hamali|round(?:ing|ed)?\s*-?off)\b[\w\s&/+.-]*$/i.test(description) &&
  (/\b(charges?|chgs?|exp(?:enses?)?|off|freight|cartage|hamali|octroi)\b/i.test(description) || !/\d/.test(description));

/** A summary row under the goods ("TRANPORT CHARGES 600.00", "ROUND OFF 0.02"): the table is over. */
export const isSummaryRow = (row: string) => {
  const m = row.match(/^(.*?)[\s₹]*-?[\d,]+\.\d{2}\s*$/);
  return !!m && (isCharge(m[1].trim()) || /^(?:output\b|input\b|[csi]gst\b|tcs\b|less\b|discount\b|round)/i.test(m[1].trim()));
};

const UOM_TOKEN = /\b(NOS|PCS|PC|KG|MTR|MTRS|LTR|LTRS|SET|SETS|BOX|PKT|RLL|ROLL|MT|FT|INCH|DOZ|GRAM|GM)\b/i;

export function parseGenericInvoiceLines(pages: PositionedLine[][]): { lines: ParsedInvoiceLine[]; warnings: string[] } | null {
  const header = findHeader(pages);
  if (!header) return null;
  const { columns } = header;
  const lines: ParsedInvoiceLine[] = [];
  const warnings: string[] = [];

  const finishRow = (cells: Map<Role, string>, joined: string) => {
    const qtyText = cells.get("qty") ?? "";
    const qty = firstNumber(qtyText);
    const rate = firstNumber(cells.get("rate") ?? "");
    if (!Number.isFinite(qty) || !Number.isFinite(rate) || qty <= 0) return false;
    const disc = firstNumber(cells.get("disc") ?? "");
    const amountCell = cells.get("amount");
    let amount = amountCell ? firstNumber(amountCell) : NaN;
    const expected = r2(qty * rate * (1 - (Number.isFinite(disc) ? disc : 0) / 100));
    if (!Number.isFinite(amount)) amount = expected;
    const uomMatch = qtyText.match(/\/\s*([A-Za-z]{1,6})/) ?? qtyText.match(UOM_TOKEN) ?? cells.get("uom")?.match(UOM_TOKEN);
    const cgst = firstNumber(cells.get("cgst") ?? "");
    const sgst = firstNumber(cells.get("sgst") ?? "");
    const igst = firstNumber(cells.get("igst") ?? "");
    const gstpct = firstNumber(cells.get("gstpct") ?? "");
    const gstPercent = Number.isFinite(igst) ? igst : Number.isFinite(cgst) || Number.isFinite(sgst) ? (cgst || 0) + (sgst || 0) : Number.isFinite(gstpct) ? gstpct : 0;
    // The serial number can fall inside the description column ("1 M.S. Fire Hose Reel Drum").
    const description = (cells.get("desc") ?? "").trim().replace(new RegExp(`^${lines.length + 1}\\s+(?=[A-Za-z0-9])`), "");
    if (!description) return false;
    const row: ParsedInvoiceLine = {
      description,
      hsn: cells.get("hsn")?.replace(/\s+/g, "") || undefined,
      quantity: qty,
      uom: uomMatch?.[1]?.toUpperCase(),
      rate,
      gstPercent,
      taxable: amount,
      total: gstPercent > 0 ? r2(amount * (1 + gstPercent / 100)) : amount,
    };
    lines.push(row);
    if (Math.abs(expected - amount) > Math.max(2, amount * 0.02))
      warnings.push(`Line ${lines.length} (${description.slice(0, 40)}): Qty × Rate = ${expected.toLocaleString("en-IN")} but Amount = ${amount.toLocaleString("en-IN")} — please verify the rate.`);
    void joined;
    return true;
  };

  outer: for (let p = header.page; p < pages.length; p++) {
    const pageLines = pages[p];
    for (let i = p === header.page ? header.line + 1 : 0; i < pageLines.length; i++) {
      const line = pageLines[i];
      if (/DESCRIPTION/i.test(line.text) && /QTY|QUANTITY/i.test(line.text)) continue; // header row / repeated header on next page
      if (STOP_RE.test(line.text) || isSummaryRow(line.text)) break outer;
      const cells = cellsOf(line, columns);
      if (finishRow(cells, line.text)) continue;
      // Description wrapped onto its own printed line (only the description column has text).
      const descOnly = (cells.get("desc") ?? "").trim();
      const othersNumeric = ["qty", "rate", "amount"].some((r) => Number.isFinite(firstNumber(cells.get(r as Role) ?? "")));
      const last = lines[lines.length - 1];
      if (last && descOnly && !othersNumeric) last.description = `${last.description} ${descOnly}`.replace(/\s+/g, " ").trim();
    }
  }

  return lines.length ? { lines, warnings } : null;
}
