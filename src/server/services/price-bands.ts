import type { IPriceBand } from "@/server/models/project-site-log";
import * as X from "@/lib/exact-money";

/** One price batch: exact quantity, exact rate and exact value (quantity × rate), no rounding. */
export function bandOf(q: X.Exact, rate: X.Exact, from?: IPriceBand): IPriceBand {
  const value = X.mul(q, rate);
  return {
    rate: X.toNumber(rate),
    rateExact: X.toText(rate),
    quantity: X.toNumber(q),
    value: X.toNumber(value),
    valueExact: X.toText(value),
    ...(from?.lot ? { lot: from.lot } : {}),
    ...(from?.referenceNo ? { referenceNo: from.referenceNo } : {}),
    ...(from?.date ? { date: from.date } : {}),
  };
}

/** Takes `takeQty` off the front of a set of price bands (FIFO), splitting the band it lands in. Exact. */
export function splitPriceBands(bands: IPriceBand[], takeQty: number, fallbackRate: string): { taken: IPriceBand[]; left: IPriceBand[] } {
  const want = X.exact(takeQty);
  const fallback = X.exact(fallbackRate);
  if (!bands || bands.length === 0) {
    return { taken: X.cmp(want, X.exact(0)) > 0 ? [bandOf(want, fallback)] : [], left: [] };
  }
  let remaining = want;
  const taken: IPriceBand[] = [];
  const left: IPriceBand[] = [];
  for (const b of bands) {
    const bq = X.exact(b.quantity);
    const rate = X.exact(b.rateExact ?? b.rate);
    const take = X.cmp(remaining, X.exact(0)) > 0 ? X.min(bq, remaining) : X.exact(0);
    if (!X.isZero(take)) taken.push(bandOf(take, rate, b));
    remaining = X.sub(remaining, take);
    const rest = X.sub(bq, take);
    if (!X.isZero(rest)) left.push(bandOf(rest, rate, b));
  }
  // Quantity the recorded batches do not cover (legacy rows) is never dropped: it takes the fallback rate.
  if (X.cmp(remaining, X.exact(0)) > 0) taken.push(bandOf(remaining, fallback));
  return { taken, left };
}

/** A dispatch row built from one price batch, so each row carries exactly one rate. */
export function rowFromBand(b: IPriceBand) {
  return { quantity: b.quantity, rate: Number(b.rateExact ?? b.rate), rateExact: b.rateExact, value: b.value, valueExact: b.valueExact, priceBands: [b] };
}

/** Quantity, rate and exact value of a row made of these batches. The rate shown is the first batch's. */
export function bandsRow(bands: IPriceBand[]) {
  const quantity = bands.reduce((s, b) => X.add(s, X.exact(b.quantity)), X.exact(0));
  const value = bands.reduce((s, b) => X.add(s, X.exact(b.valueExact ?? b.value)), X.exact(0));
  return {
    quantity: X.toNumber(quantity),
    rate: bands[0]?.rate ?? 0,
    rateExact: bands[0]?.rateExact ?? "0",
    value: X.toNumber(value),
    valueExact: X.toText(value),
  };
}
