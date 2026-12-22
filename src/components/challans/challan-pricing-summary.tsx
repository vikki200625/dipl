"use client";

import { inrFull } from "@/lib/format";
import { mulTexts, sumTexts } from "@/lib/exact-money";

interface Row {
  productId: string;
  quantity: number;
  rate: number;
  rateExact?: string;
  free: boolean;
  material?: { size?: string };
}

const costOf = (r: Row) =>
  mulTexts(r.quantity, r.rateExact ?? String(r.rate ?? 0));

/** In-app only: what this challan's goods cost at their batch rates, billable vs free issue, all exact. */
export function ChallanPricingSummary({
  rows,
  gstPercent,
  intraState,
}: {
  rows: Row[];
  gstPercent: number;
  intraState: boolean;
}) {
  const costTotal = sumTexts(rows.map(costOf));
  const bill = rows.filter((r) => !r.free);
  const free = rows.filter((r) => r.free);
  const qtyOf = (list: Row[]) =>
    list.reduce((t, r) => t + r.quantity, 0).toLocaleString("en-IN");
  const billTaxable = sumTexts(bill.map(costOf));
  const billGst = mulTexts(billTaxable, String(gstPercent / 100));
  const billTotal = sumTexts([billTaxable, billGst]);
  const freeCost = sumTexts(free.map(costOf));
  // Same item on more than one line = it was taken from more than one price batch (oldest first).
  const perItem = new Map<string, Set<string>>();
  for (const r of rows) {
    const k = `${r.productId}|${r.material?.size ?? ""}`;
    perItem.set(
      k,
      (perItem.get(k) ?? new Set()).add(r.rateExact ?? String(r.rate ?? 0)),
    );
  }
  const split = [...perItem.values()].filter((v) => v.size > 1).length;
  const line = "flex items-baseline justify-between gap-3 text-[13px]";
  return (
    <section className="card-pad space-y-3">
      <div className="kicker">Pricing summary</div>
      <div className="space-y-2">
        <div className={line}>
          <span className="text-ink-500">Lines · units</span>
          <span className="tnum text-ink-900">
            {rows.length} · {qtyOf(rows)}
          </span>
        </div>
        <div className={line}>
          <span className="text-ink-500">Different items</span>
          <span className="tnum text-ink-900">{perItem.size}</span>
        </div>
        <div className={line}>
          <span className="text-ink-500">Items split across price batches</span>
          <span className="tnum text-ink-900">{split}</span>
        </div>
        <div className="border-t border-paper-200 pt-2 space-y-2">
          <div className={line}>
            <span className="text-ink-500">
              Billable · {bill.length} lines · {qtyOf(bill)} units
            </span>
            <span className="tnum text-ink-900">{inrFull(billTaxable)}</span>
          </div>
          <div className={line}>
            <span className="text-ink-500">
              GST {gstPercent}%
              {intraState
                ? ` (CGST ${gstPercent / 2}% + SGST ${gstPercent / 2}%)`
                : " (IGST)"}
            </span>
            <span className="tnum text-ink-900">{inrFull(billGst)}</span>
          </div>
          <div className={line}>
            <span className="font-medium text-ink-700">
              Charged to customer
            </span>
            <span className="tnum font-semibold text-ink-900">
              {inrFull(billTotal)}
            </span>
          </div>
        </div>
        <div className="border-t border-paper-200 pt-2 space-y-2">
          <div className={line}>
            <span className="text-ink-500">
              Free issue · {free.length} lines · {qtyOf(free)} units
            </span>
            <span className="tnum text-ink-900">{inrFull(freeCost)}</span>
          </div>
          <div className={line}>
            <span className="font-medium text-ink-700">
              Cost of all goods, at batch rates
            </span>
            <span className="tnum font-semibold text-ink-900">
              {inrFull(costTotal)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
