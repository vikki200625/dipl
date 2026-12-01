import { PO_LETTERHEAD } from "@/config/brand";

/** Standard GST rate on fire-safety works contracts. */
export const GST_RATE = 18;

/** The supplier's own state — a supply inside this state splits into CGST + SGST. */
export const HOME_STATE = PO_LETTERHEAD.state;

const STATES_AND_UTS = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
];

/** Every state and union territory, alphabetical — the options for "place of supply". */
export const INDIAN_STATES = [...STATES_AND_UTS].sort((a, b) => a.localeCompare(b));

const normalise = (s: string) => s.trim().toLowerCase();

/**
 * Standard 15-character GSTIN: 2-digit state code, 10-character PAN,
 * entity number, the letter Z, then the check digit.
 */
export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** GSTINs are case-insensitive but always stored/displayed in capitals. */
export const normaliseGstin = (s: string) => s.trim().toUpperCase();

/** A place of supply in the supplier's own state is an intra-state (CGST + SGST) supply. */
export function isIntraState(placeOfSupply?: string | null) {
  return !placeOfSupply || normalise(placeOfSupply) === normalise(HOME_STATE);
}

/**
 * Split GST on a taxable value into the components that appear on the invoice.
 * Intra-state → CGST + SGST (half the rate each); inter-state → IGST (full rate).
 * Amounts are rounded to the nearest rupee so the printed components always add up.
 */
export function gstBreakdown(taxable: number, placeOfSupply?: string | null, rate = GST_RATE) {
  const base = Math.max(0, Number.isFinite(taxable) ? taxable : 0);
  const intraState = isIntraState(placeOfSupply);
  const tax = Math.round((base * rate) / 100);
  const cgst = intraState ? Math.round(tax / 2) : 0;
  const sgst = intraState ? tax - cgst : 0;
  const igst = intraState ? 0 : tax;

  return {
    intraState,
    taxable: base,
    rate,
    cgst,
    sgst,
    igst,
    tax,
    total: base + tax,
  };
}
