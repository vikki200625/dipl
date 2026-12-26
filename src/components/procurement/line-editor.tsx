"use client";

import { Plus, Trash2 } from "lucide-react";
import { inrExact } from "@/lib/format";

export interface SkuOption {
  _id: string;
  sku: string;
  name: string;
  size?: string;
  unit: string;
  purchasePrice?: number;
}

export interface LineDraft {
  product: string;
  quantity: string;
  rate: string;
  gstPercent: string;
  /** The PO line this invoice line bills, when capturing against a logistics order. */
  primaryOrderLine?: string;
  /** Size carried from the PO line, shown even before/if the SKU list lacks this material. */
  size?: string;
  /** The wording printed on the supplier's bill, kept so the choice can be remembered for that supplier. */
  billText?: string;
  /** "ai" | "model" | "fuzzy" when the item was judged rather than known, so it is flagged for a check. */
  matchKind?: string;
  /** Closest inventory items, offered when the bill's item is not in the inventory. */
  suggestions?: { productId: string; sku: string; name: string; size?: string }[];
}

const JUDGED = new Set(["ai", "model", "fuzzy"]);

export const blankLine = (): LineDraft => ({ product: "", quantity: "", rate: "", gstPercent: "18" });

export function lineTotals(lines: LineDraft[], withGst: boolean) {
  const taxable = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.rate) || 0), 0);
  const gst = withGst
    ? lines.reduce((s, l) => s + ((Number(l.quantity) || 0) * (Number(l.rate) || 0) * (Number(l.gstPercent) || 0)) / 100, 0)
    : 0;
  return { taxable, gst, total: taxable + gst };
}

export function LineEditor({
  lines,
  onChange,
  products,
  withGst = false,
}: {
  lines: LineDraft[];
  onChange: (lines: LineDraft[]) => void;
  products: SkuOption[];
  withGst?: boolean;
}) {
  const update = (i: number, patch: Partial<LineDraft>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const t = lineTotals(lines, withGst);
  const cell = "field !py-1.5 !text-[13px]";

  return (
    <div>
      <div className="label mb-1.5">Lines</div>
      <div className="border border-paper-200 overflow-x-auto">
        <table className="w-full min-w-[620px]">
          <thead>
            <tr>
              <th className="th">SKU</th>
              <th className="th w-24 text-right">Qty</th>
              <th className="th w-28 text-right">Rate ₹</th>
              {withGst && <th className="th w-20 text-right">GST %</th>}
              <th className="th w-28 text-right">Amount</th>
              <th className="th w-10" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const p = products.find((x) => x._id === l.product);
              return (
                <tr key={i}>
                  <td className="px-2 py-1.5">
                    <select
                      aria-label={`Line ${i + 1} SKU`}
                      className={cell}
                      value={l.product}
                      onChange={(e) => {
                        const np = products.find((x) => x._id === e.target.value);
                        update(i, {
                          product: e.target.value,
                          matchKind: undefined,
                          rate: l.rate || (np?.purchasePrice ? String(Math.round(np.purchasePrice * 100) / 100) : ""),
                        });
                      }}
                    >
                      <option value="">Select SKU</option>
                      {products.map((o) => (
                        <option key={o._id} value={o._id}>
                          {o.sku} · {o.name}
                          {o.size ? ` · ${o.size}` : ""}
                        </option>
                      ))}
                    </select>
                    {(p?.size || l.size) && <div className="mt-1 text-[11px] text-ink-400">Size: {p?.size || l.size}</div>}
                    {l.billText && (
                      <div className="mt-1 text-[11px] text-ink-500">
                        On the bill: {l.billText}
                        {l.product && JUDGED.has(l.matchKind ?? "") && <span className="ml-1 font-medium text-warn">· matched automatically, please check</span>}
                      </div>
                    )}
                    {!l.product && !!l.billText && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="font-medium text-warn">{l.suggestions?.length ? "No exact item in inventory. Closest:" : "Nothing similar in inventory. Pick an item or remove the line."}</span>
                        {l.suggestions?.map((s) => (
                          <button
                            key={s.productId}
                            type="button"
                            onClick={() => update(i, { product: s.productId, matchKind: undefined })}
                            className="rounded-md border border-paper-200 bg-white px-2 py-0.5 text-left text-ink-700 hover:bg-paper-100"
                          >
                            {s.sku} · {s.name}
                            {s.size ? ` · ${s.size}` : ""}
                          </button>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      aria-label={`Line ${i + 1} quantity`}
                      type="number"
                      min={0}
                      className={`${cell} text-right`}
                      value={l.quantity}
                      placeholder={p?.unit}
                      onChange={(e) => update(i, { quantity: e.target.value })}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      aria-label={`Line ${i + 1} rate`}
                      type="number"
                      min={0}
                      step="0.01"
                      className={`${cell} text-right`}
                      value={l.rate}
                      onChange={(e) => update(i, { rate: e.target.value })}
                    />
                  </td>
                  {withGst && (
                    <td className="px-2 py-1.5">
                      <input
                        aria-label={`Line ${i + 1} GST`}
                        type="number"
                        min={0}
                        max={28}
                        className={`${cell} text-right`}
                        value={l.gstPercent}
                        onChange={(e) => update(i, { gstPercent: e.target.value })}
                      />
                    </td>
                  )}
                  <td className="px-2 py-1.5 text-right tnum text-[13px]">
                    {inrExact((Number(l.quantity) || 0) * (Number(l.rate) || 0))}
                  </td>
                  <td className="px-1 py-1.5 text-center">
                    <button
                      type="button"
                      aria-label={`Remove line ${i + 1}`}
                      disabled={lines.length === 1}
                      onClick={() => onChange(lines.filter((_, j) => j !== i))}
                      className="p-1.5 text-ink-400 hover:text-neg disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <button type="button" onClick={() => onChange([...lines, blankLine()])} className="btn-ghost !py-1 !px-2.5 !text-[12px]">
          <Plus className="h-3.5 w-3.5" /> Add line
        </button>
        <div className="text-right text-[13px] tnum space-y-0.5">
          {withGst && (
            <>
              <div className="text-ink-500">Taxable {inrExact(t.taxable)}</div>
              <div className="text-ink-500">GST {inrExact(t.gst)}</div>
            </>
          )}
          <div className="font-semibold text-ink-900">Total {inrExact(t.total)}</div>
        </div>
      </div>
    </div>
  );
}
