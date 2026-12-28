/** Money to 2dp — kills float dust (e.g. 203853.59999999998) at the source, before storage/display. */
export const r2 = (n: number) => Math.round(n * 100) / 100;

export function inr(n: number) {
  const v = Math.round(n);
  return (v < 0 ? "−₹" : "₹") + Math.abs(v).toLocaleString("en-IN");
}

/** Per-unit rate/price — keeps up to 2 decimals (5.25 stays 5.25) instead of rounding to the rupee like inr(). */
export function inrRate(n: number) {
  const formatted = Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return (n < 0 ? "−₹" : "₹") + formatted;
}

/**
 * Money with paise shown only when the amount actually has paise:
 * 1550 → ₹1,550; 103.33 → ₹103.33; 100.5 → ₹100.50. Display-only —
 * the amount itself is rounded to 2dp first so float dust never shows.
 */
export function inrPaise(n: number) {
  const v = r2(n);
  if (Math.abs(v - Math.round(v)) < 0.005) return inr(v);
  return inrExact(v);
}

/**
 * FIFO slices of a movement, e.g. "10 × ₹100.00 + 5 × ₹110.00" —
 * the actual lot rates that make up the value, never a blended average.
 * Returns null for a single band (the caller shows that one rate directly).
 */
export function priceBandText(bands?: { quantity: number; rate: number; rateExact?: string }[] | null): string | null {
  if (!bands || bands.length < 2) return null;
  return bands.map((b) => `${b.quantity} × ${inrText(b.rateExact, b.rate)}`).join(" + ");
}

/**
 * An amount from its stored decimal text, shown with exactly 2 decimals (the client wants paise, no more):
 * 1003.7 → ₹1,003.70, 258.33325 → ₹258.33. Only the display is rounded (half up, on the text, no floating
 * point) — the stored value keeps every digit, and totals are added from those exact values first.
 * Rows saved before exact values existed have no text, so the stored number is used.
 */
export function inrText(text?: string | null, fallback?: number | null): string {
  const t = text ?? (fallback === undefined || fallback === null ? "" : String(fallback));
  if (!t) return "—";
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) return fallback !== undefined && fallback !== null ? inrExact(fallback) : "—"; // exponent form etc.
  const [, sign, int, frac = ""] = m;
  // Round half up to 2 decimals on the digits themselves.
  let cents = BigInt(int + frac.slice(0, 2).padEnd(2, "0"));
  if ((frac[2] ?? "0") >= "5") cents += BigInt(1);
  const digits = cents.toString().padStart(3, "0");
  const whole = digits.slice(0, -2);
  const paise = digits.slice(-2);
  const head = whole.length <= 3 ? whole : whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + whole.slice(-3);
  const negative = sign === "-" && cents !== BigInt(0);
  return `${negative ? "−" : ""}₹${head}.${paise}`;
}

/** Money at exact 2dp (887.80 stays 887.80) — for invoice lines/totals where the paisa must match the bill. */
export function inrExact(n: number) {
  const formatted = Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? "−₹" : "₹") + formatted;
}

export function inrShort(n: number) {
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(1)} K`;
  return `${sign}₹${abs.toFixed(0)}`;
}

export function qty(n: number, unit?: string) {
  const v = Math.abs(n % 1) < 0.005 ? Math.round(n).toLocaleString("en-IN") : n.toFixed(2);
  return unit ? `${v} ${unit}` : v;
}

const METRE_RE = /^(m|mt|mtrs?|met(er|re)s?|rmt)\.?$/i;

/** True for anything stocked in metres, however the unit is spelt (Mtr, MTR, Meter…). */
export function isMetreUnit(unit?: string) {
  return METRE_RE.test((unit ?? "").trim());
}

export interface CountedUnit {
  unit: string;
  size: number;
}

/**
 * A material's "counted" unit (e.g. Box) and how many stock units make up
 * one, if it has one. Never for anything stocked in metres: pipe is bought,
 * sent and paid for by the metre, and lengths vary, so no piece count is
 * worked out — even where older materials still carry "6 Mtr per Nos".
 */
export function countedUnitOf(unit?: string, _name?: string, countedUnit?: string, countedUnitSize?: number): CountedUnit | null {
  if (isMetreUnit(unit)) return null;
  if (countedUnit && countedUnitSize && countedUnitSize > 0) return { unit: countedUnit, size: countedUnitSize };
  return null;
}

export function qtyDual(n: number, unit?: string, name?: string, countedUnit?: string, countedUnitSize?: number) {
  const base = qty(n, unit);
  const counted = countedUnitOf(unit, name, countedUnit, countedUnitSize);
  return counted ? `${base} (${qty(n / counted.size, counted.unit)})` : base;
}

export function shortDate(d: string | Date) {
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" });
}

export function timeAgo(d: string | Date) {
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return shortDate(d);
}

/** Whole days elapsed since `d` (0 if it was today). */
export function daysSince(d: string | Date) {
  return Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000));
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 23 → "23rd" */
export function ordinal(n: number) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

/** Exact decimal text as ₹ with Indian digit grouping — every digit kept, nothing rounded. */
export function inrFull(text: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return `₹${text}`;
  const [, sign, int, frac] = m;
  const grouped = int.length <= 3 ? int : int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + int.slice(-3);
  const f = frac ? frac.replace(/0+$/, "") : "";
  return `${sign}₹${grouped}${f ? "." + f : ""}`;
}
