/**
 * PO-vs-bill reconciliation: how much of each PO line this bill sends, and
 * what is still outstanding after it.
 *
 * Pure (no DB, no React) so the server parser and the capture form compute
 * exactly the same answer.
 *
 * Rules:
 * - A bill line is allocated only to PO lines for the SAME catalogue item,
 *   in PO order, and never more than each line's outstanding balance.
 * - Quantity beyond every balance is "over-billed" and is recorded on the
 *   last PO line for that item. It is never dropped.
 * - A bill line with no item picked, an item not on the PO, or a zero or
 *   invalid quantity is reported in its own list. It is never silently ignored.
 */

export type PoLineStatus = "not_sent" | "partial" | "full" | "already_complete";

export interface PoLineInput {
  key: string;
  /** Catalogue id this PO line points at (Material or Product). */
  productId: string;
  sku?: string;
  name: string;
  ordered: number;
  /** Quantity still outstanding before this bill. */
  remainingBefore: number;
}

export interface BillLineInput {
  /** Catalogue id of the item picked for this bill line; undefined when none is picked. */
  productId?: string;
  quantity: number;
}

export interface PoLineResult extends PoLineInput {
  /** Quantity of this bill that goes against this PO line. */
  billedQty: number;
  /** Quantity billed beyond the outstanding balance. */
  excessQty: number;
  /** Still outstanding after this bill. */
  remainingAfter: number;
  status: PoLineStatus;
}

export interface ReconcileResult {
  rows: PoLineResult[];
  /** Bill-line indexes with no item picked. */
  noItem: number[];
  /** Bill-line indexes whose item is not on this PO. */
  unlinked: number[];
  /** Bill-line indexes with a zero, negative or non-numeric quantity. */
  badQty: number[];
}

const EPS = 1e-9;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function reconcilePo(poLines: PoLineInput[], billLines: BillLineInput[]): ReconcileResult {
  const rows: PoLineResult[] = poLines.map((l) => ({
    ...l,
    remainingBefore: Math.max(0, round6(l.remainingBefore)),
    billedQty: 0,
    excessQty: 0,
    remainingAfter: 0,
    status: "not_sent",
  }));
  const noItem: number[] = [];
  const unlinked: number[] = [];
  const badQty: number[] = [];

  billLines.forEach((b, i) => {
    if (!Number.isFinite(b.quantity) || b.quantity <= 0) {
      badQty.push(i);
      return;
    }
    if (!b.productId) {
      noItem.push(i);
      return;
    }
    const mine = rows.filter((r) => r.productId === b.productId);
    if (!mine.length) {
      unlinked.push(i);
      return;
    }
    let left = round6(b.quantity);
    for (const r of mine) {
      const cap = Math.max(0, round6(r.remainingBefore - r.billedQty));
      const take = Math.min(left, cap);
      r.billedQty = round6(r.billedQty + take);
      left = round6(left - take);
      if (left <= EPS) break;
    }
    if (left > EPS) {
      const last = mine[mine.length - 1];
      last.excessQty = round6(last.excessQty + left);
    }
  });

  for (const r of rows) {
    r.remainingAfter = Math.max(0, round6(r.remainingBefore - r.billedQty));
    if (r.remainingBefore <= EPS) r.status = "already_complete";
    else if (r.billedQty <= EPS) r.status = "not_sent";
    else if (r.remainingAfter <= EPS) r.status = "full";
    else r.status = "partial";
  }
  return { rows, noItem, unlinked, badQty };
}

/** Status for a stored snapshot line that predates the `status` field. */
export function statusFromNumbers(s: { remainingBefore: number; invoicedQty: number; shortQty: number }): PoLineStatus {
  if (s.remainingBefore <= EPS) return "already_complete";
  if (s.invoicedQty <= EPS) return "not_sent";
  if (s.shortQty <= EPS) return "full";
  return "partial";
}
