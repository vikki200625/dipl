import * as X from "@/lib/exact-money";

/** A delivered price batch: how many units, at what exact rate (decimal text). */
export interface CostBand {
  quantity: number;
  rate: string;
}

export interface FifoResult {
  /** Exact cost of the units taken, each at the rate of the batch it came from. */
  value: X.Exact;
  /** Batches (or parts of batches) not taken. */
  rest: CostBand[];
}

/**
 * Values `qty` units taken from the front of `bands` (oldest first): each unit costs the
 * rate of its own batch, so there is no blended average anywhere. Units the batches do not
 * cover (older records with no batch detail) are valued at `fallbackRate`.
 */
export function fifoCost(bands: CostBand[], qty: number, fallbackRate: string): FifoResult {
  let need = X.exact(qty);
  let value = X.exact(0);
  const rest: CostBand[] = [];
  for (const b of bands) {
    const bq = X.exact(b.quantity);
    const take = X.cmp(need, X.exact(0)) > 0 ? X.min(need, bq) : X.exact(0);
    if (!X.isZero(take)) {
      value = X.add(value, X.mul(take, X.exact(b.rate)));
      need = X.sub(need, take);
    }
    const left = X.sub(bq, take);
    if (!X.isZero(left)) rest.push({ quantity: X.toNumber(left), rate: b.rate });
  }
  if (X.cmp(need, X.exact(0)) > 0) value = X.add(value, X.mul(need, X.exact(fallbackRate)));
  return { value, rest };
}

/** Exact cost of a set of batches. */
export function bandsCost(bands: CostBand[]): X.Exact {
  return bands.reduce((s, b) => X.add(s, X.mul(X.exact(b.quantity), X.exact(b.rate))), X.exact(0));
}
