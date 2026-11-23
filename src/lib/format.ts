export function inr(n: number) {
  const v = Math.round(n);
  return (v < 0 ? "−₹" : "₹") + Math.abs(v).toLocaleString("en-IN");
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

// GI pipe is bought/stocked by the Mtr (that's how the vendor invoices it) but dispatched to
// site by the Nos (piece) — a standard trading length of 6m per piece. Everywhere a GI pipe
// quantity is shown, surface both units so site staff counting pieces and the office valuing
// stock by meter are looking at the same number.
const GI_PIPE_NAME_RE = /^G\.I\.PIPES\b/i;
export const GI_PIPE_METERS_PER_PIECE = 6;

/** True for the GI pipe SKUs: bought/stocked by the Mtr, but dispatched to site by the Nos (piece). */
export function isGiPipe(unit?: string, name?: string) {
  return unit === "Mtr" && !!name && GI_PIPE_NAME_RE.test(name);
}

export function qtyDual(n: number, unit?: string, name?: string) {
  const base = qty(n, unit);
  if (isGiPipe(unit, name)) {
    return `${base} (${qty(n / GI_PIPE_METERS_PER_PIECE, "Nos")})`;
  }
  return base;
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
