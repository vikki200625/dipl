/**
 * The numbers at the top of a supplier bill: invoice no., challan no., the PO it quotes, date and seller.
 * A blank field must come back as undefined, never as the next number on the page
 * (a vehicle number is not a challan number, and "Dated" is not a PO number).
 */

export interface InvoiceHeader {
  invoiceNo?: string;
  invoiceDate?: string;
  sellerName?: string;
  customerRefNo?: string;
  challanNo?: string;
}

/** PO numbers arrive as "DIPL- 264 /26-27"; stored as "DIPL - 264/26-27". Compare space-free. */
const normNo = (s: string) => s.toUpperCase().replace(/\s+/g, "");
/** "241/26-27" (flat bills) vs stored "DIPL-241/26-27": same trailing serial + financial year. */
const trailingSeq = (s: string) => {
  const m = normNo(s).match(/(\d+)\/(?:20)?(\d\d-\d\d)$/);
  return m ? `${Number(m[1])}/${m[2]}` : undefined;
};
export const samePoRef = (a: string, b: string) =>
  normNo(a) === normNo(b) || (trailingSeq(a) !== undefined && trailingSeq(a) === trailingSeq(b));

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "22/12/2026" → "2026-12-22"; also DD-MM-YYYY and "22-Dec-26" / "22 Dec 2026". */
function toIsoDate(s: string): string | undefined {
  const m = s.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const named = s.match(/(\d{1,2})[\s\-.]+([A-Za-z]{3,9})[\s\-.]+(\d{2,4})/);
  const mon = named ? MONTHS.indexOf(named[2].slice(0, 3).toUpperCase()) : -1;
  if (!named || mon < 0) return undefined;
  const y = named[3].length === 2 ? `20${named[3]}` : named[3];
  return `${y}-${String(mon + 1).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
}

/** Indian registration plate, allowing the O/0 mix-ups scans produce: MH46BU0546, MH-01-CQ-1502, MHO3ESO981. */
export const isVehicleNo = (t: string) => /^[A-Z]{2}[\s-]?[0-9O]{1,2}[\s-]?[A-Z]{1,3}[\s-]?[0-9O]{4}$/i.test(t.trim());
const isGstin = (t: string) => /^\d{2}[A-Z]{5}[0-9O]{4}[A-Z0-9]{4}$/i.test(t);
const isDateTok = (t: string) => /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}$/.test(t) || /^\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4}$/.test(t);
/** Our own PO number, however the supplier spaced it: "DIPL- 264 /26-27", "PO.NO.DIPL-267/26-27", "PO-0152". */
const OWN_PO = /\bDIPL\s*[-/.:]?\s*(\d+)\s*\/\s*((?:20)?\d\d\s*-\s*\d\d)|\bPO-(\d{4,})\b/i;

/** Something that can be a supplier's document number: not a date, plate, GSTIN, long e-way/ack number or our own PO. */
export const isDocNo = (t: string) =>
  /^[A-Za-z0-9][A-Za-z0-9\-/.]*$/.test(t) &&
  t.replace(/\D/g, "").length >= 2 &&
  !/^\d{12,}$/.test(t) &&
  !isDateTok(t) &&
  !isVehicleNo(t) &&
  !isGstin(t) &&
  !/^(PO|DIPL)\b/i.test(t);

/** A scan can read "345/2026-27" as "34512026-27". Put the slash back when what follows is a financial year. */
function repairSlash(t: string): string {
  const m = t.match(/^(.*\d)[1lI|]((?:20)?(\d\d)-(\d\d))$/);
  return m && !t.includes("/") && Number(m[4]) === Number(m[3]) + 1 ? `${m[1]}/${m[2]}` : t;
}

const tokensOf = (s: string) => (s.match(/[A-Za-z0-9][A-Za-z0-9\-/.|]*/g) ?? []).map((t) => repairSlash(t.replace(/[.\-/]+$/, "")));
/** A row that starts another labelled field, so its value belongs to that field. */
const LABELLED_ROW = /^[A-Za-z][A-Za-z.\s/&'-]*(?:\bNo\b\.?|\bDate\b|:)/i;

/**
 * The value belonging to a label.
 * "Label :" prints its value on the same row, or alone on the very next one, so nothing there means blank.
 * Tally-style tables print "Invoice No. Dated" with the values a few rows below.
 */
function valueFor(lines: string[], label: RegExp, accept: (t: string) => boolean, reach = 8): string | undefined {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(label);
    if (!m) continue;
    const rest = lines[i].slice((m.index ?? 0) + m[0].length);
    const hasColon = /^\s*[.]?\s*:/.test(rest) || /:\s*$/.test(m[0]);
    // Stop at the next label on the same row ("Challan No. : N/8217 Broker Name : DIRECT").
    const own = rest.replace(/^[\s.:]+/, "").split(/\b(?:Dated?|Dt|Mode|Broker|P\.?\s?O\.?\s?No|Payment|Vehicle|Challan|Delivery|IRN)\b/i)[0];
    const same = tokensOf(own).slice(0, 2).find(accept);
    if (same) return same;
    const below = lines.slice(i + 1, i + (hasColon ? 2 : reach + 1));
    const found: string[] = [];
    for (const row of below) {
      if (/^(Buyer|Sl\b|Sr\b|Description)/i.test(row)) break;
      if (hasColon && LABELLED_ROW.test(row)) break;
      const toks = tokensOf(row);
      // A bare number counts only when it leads the row; "702/26-27"-shaped ones count anywhere.
      found.push(...toks.filter((t, k) => accept(t) && (/[/-]/.test(t) || k === 0)));
    }
    const hit = found.find((t) => /\/|\d-\d/.test(t)) ?? (hasColon ? found[0] : undefined);
    if (hit) return hit;
  }
  return undefined;
}

function readPoRef(lines: string[], invoiceNo?: string): string | undefined {
  // Our own number format is unmistakable wherever it is printed.
  for (const l of lines) {
    const m = l.replace(/\bDIPL\s*-?\s*\S+/i, (s) => repairSlash(s)).match(OWN_PO);
    if (m) return m[1] ? `DIPL-${m[1]}/${m[2].replace(/\s+/g, "")}` : `PO-${m[3]}`;
  }
  const LABEL = /Customer\s*(?:Ref(?:erence)?|Order)\s*(?:No)?|\bP\.?\s?O\.?[\s.]*No|Buyer['’]?s?\s*Order\s*No|\bYour\s*Ref/i;
  return valueFor(lines, LABEL, (t) => /\d/.test(t) && t !== invoiceNo && isDocNo(t));
}

function readSeller(lines: string[], text: string): string | undefined {
  const tidy = (s?: string) => s?.replace(/\s+/g, " ").trim() || undefined;
  const notSeller = /For,|Bank|Branch|Consignee|Buyer|Ship\s*to|Bill\s*to|Transport|Tranport|Stockist|Stockiest|Manufacturer|Warehouse/i;
  return (
    tidy(text.match(/Firm\s*Name\s*:?\s*(.+)/i)?.[1]) ??
    tidy(lines.find((l) => /(PVT\.?\s*LTD|PRIVATE\s+LIMITED)/i.test(l) && !notSeller.test(l))) ??
    tidy(
      lines.find(
        (l) =>
          /\b(ENTERPRISES?|TRADERS|TRADING|INDUSTRIES|CORPORATION|ENGINEERING|ENGINEERS|ALLOYS|STEELS?|SERVICES|SOLUTIONS|SUPPLIERS?|AGENCIES|COMPANY)\b/i.test(l) &&
          !notSeller.test(l) &&
          l.length < 80 &&
          !/:/.test(l)
      )
    ) ??
    tidy(text.match(/For,?\s+([A-Z][A-Za-z .&]{4,50})$/m)?.[1])
  );
}

export function readInvoiceHeader(lines: string[]): InvoiceHeader {
  const text = lines.join("\n");
  // Scans often read the capital I of "Invoice" as l or 1.
  const invoiceNo = valueFor(lines, /[Il1]nvoice\s*(?:No\b\.?|Number|#)/i, isDocNo);
  const customerRefNo = readPoRef(lines, invoiceNo);
  let challanNo = valueFor(lines, /Challan\s*No\b\.?|Dispatch\s*Doc\.?\s*No\b\.?/i, isDocNo);
  // Tally bills give the challan as "Delivery Note"; its value is on that row or one of the next two.
  challanNo ??= valueFor(lines, /Delivery\s*Note\b(?!\s*Date)/i, isDocNo, 2);
  if (challanNo && customerRefNo && normNo(challanNo) === normNo(customerRefNo)) challanNo = undefined;

  let invoiceDate: string | undefined;
  for (const re of [/Invoice\s*(?:Date|Dt)\b/i, /[Il1]nvoice\s*No\b/i, /\bDated?\b/i]) {
    for (let i = 0; i < lines.length && !invoiceDate; i++) {
      const m = lines[i].match(re);
      if (m) invoiceDate = [lines[i].slice((m.index ?? 0) + m[0].length), ...lines.slice(i + 1, i + 6)].map(toIsoDate).find(Boolean);
    }
    if (invoiceDate) break;
  }
  return { invoiceNo, invoiceDate, sellerName: readSeller(lines, text), customerRefNo, challanNo };
}
