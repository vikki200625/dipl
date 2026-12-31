"use client";

import { useState, type ReactNode } from "react";
import { Modal } from "@/components/ui/modal";
import { ViewPoModal } from "@/components/procurement/view-po-modal";
import { inrPaise } from "@/lib/format";

export interface OrderBreakdownRow {
  id: string;
  orderNo: string;
  vendor: string;
  destination: string;
  value: number;
  /** Delivery state, or how the value is made up. */
  note?: ReactNode;
}

/** The orders behind a number on a card, adding up to that number. An order number opens the PO on top. */
export function OrdersBreakdownModal({
  title,
  intro,
  rows,
  error,
  onClose,
}: {
  title: string;
  intro: string;
  /** null while loading. */
  rows: OrderBreakdownRow[] | null;
  error?: string;
  onClose: () => void;
}) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const total = rows?.reduce((s, r) => s + r.value, 0) ?? 0;

  return (
    <>
      <Modal open onClose={onClose} title={title} maxWidth="max-w-xl">
        <p className="text-[12.5px] text-ink-500">{intro}</p>
        {error ? (
          <p role="alert" className="mt-4 text-[13px] text-neg">{error}</p>
        ) : !rows ? (
          <p className="py-8 text-center text-[13px] text-ink-400">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-ink-400">No orders here.</p>
        ) : (
          <>
            <ul className="mt-3 divide-y divide-paper-200">
              {rows.map((r) => (
                <li key={r.id} className="flex items-start justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-ink-900">{r.vendor}</div>
                    <div className="mt-0.5 text-[11.5px] text-ink-500">
                      <button type="button" onClick={() => setPreviewId(r.id)} className="link font-mono">
                        {r.orderNo}
                      </button>{" "}
                      → {r.destination}
                    </div>
                    {r.note && <div className="tnum mt-0.5 text-[11.5px] leading-snug text-ink-500">{r.note}</div>}
                  </div>
                  <div className="tnum shrink-0 text-[13.5px] font-semibold text-ink-900">{inrPaise(r.value)}</div>
                </li>
              ))}
            </ul>
            <div className="flex items-baseline justify-between gap-4 border-t border-ink-900 pt-3 font-semibold text-ink-900">
              <span className="text-[13.5px]">
                Total of {rows.length} order{rows.length === 1 ? "" : "s"}
              </span>
              <span className="tnum text-[15px]">{inrPaise(total)}</span>
            </div>
          </>
        )}
      </Modal>
      <ViewPoModal orderId={previewId} onClose={() => setPreviewId(null)} />
    </>
  );
}
