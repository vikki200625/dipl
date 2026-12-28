"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Download, FileText } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inrExact, inrRate, qtyDual, shortDate } from "@/lib/format";
import { withPieces } from "@/lib/pieces";
import {
  PurchaseOrderPaper,
  PurchaseOrderPrintStyle,
  downloadPurchaseOrderPdf,
  purchaseOrderTotals,
  type PurchaseOrder,
} from "./purchase-order-paper";

/**
 * Quick look at a PO before deciding to open the full page — download the
 * same PDF straight from here, or jump to the full detail view.
 */
export function ViewPoModal({ orderId, onClose }: { orderId: string | null; onClose: () => void }) {
  const [state, setState] = useState<{ id: string; order?: PurchaseOrder; error?: string } | null>(null);

  useEffect(() => {
    if (!orderId) return;
    let live = true;
    apiFetch(`/api/primary-orders/${orderId}`).then((j) => {
      if (!live) return;
      setState(j.success ? { id: orderId, order: j.data } : { id: orderId, error: j.error?.message ?? "Could not load the order" });
    });
    return () => {
      live = false;
    };
  }, [orderId]);

  const current = state && state.id === orderId ? state : null;
  const o = current?.order;
  const { subtotal, freight, taxable, gstPercent, half, grand } = o ? purchaseOrderTotals(o) : { subtotal: 0, freight: 0, taxable: 0, gstPercent: 18, half: 0, grand: 0 };
  const toInventory = o?.destination !== "project";

  return (
    <>
      <Modal open={!!orderId} onClose={onClose} title={o?.orderNo ?? "Purchase order"} maxWidth="max-w-2xl">
        {!orderId ? null : !current ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-4 w-3/4 bg-paper-200 animate-pulse" />
            ))}
          </div>
        ) : current.error || !o ? (
          <p className="text-[13px] text-neg">{current.error}</p>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13px] text-ink-500">{o.vendor?.vendorName ?? "Vendor"}</div>
                <div className="font-serif text-[20px] text-ink-900">{o.orderNo}</div>
              </div>
              <StatusBadge status={o.status} />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="border border-paper-200 bg-paper-100/60 px-3 py-2.5">
                <div className="text-[11px] uppercase tracking-wider text-ink-400">Items</div>
                <div className="tnum mt-0.5 text-[15px] font-medium text-ink-900">{o.lines.length}</div>
              </div>
              <div className="border border-paper-200 bg-paper-100/60 px-3 py-2.5">
                <div className="text-[11px] uppercase tracking-wider text-ink-400">Value</div>
                <div className="tnum mt-0.5 text-[15px] font-medium text-ink-900">{inrExact(grand)}</div>
              </div>
              <div className="border border-paper-200 bg-paper-100/60 px-3 py-2.5">
                <div className="text-[11px] uppercase tracking-wider text-ink-400">Expected</div>
                <div className="mt-0.5 text-[15px] font-medium text-ink-900">{shortDate(o.expectedDate)}</div>
              </div>
              <div className="border border-paper-200 bg-paper-100/60 px-3 py-2.5">
                <div className="text-[11px] uppercase tracking-wider text-ink-400">Delivering to</div>
                <div className="mt-0.5 text-[15px] font-medium text-ink-900">
                  {toInventory ? "DIPL Godown" : o.project?.projectId ?? "Project"}
                </div>
              </div>
            </div>

            <div className="border border-paper-200 overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Material</th>
                    <th className="th text-right">Qty</th>
                    <th className="th text-right">Rate</th>
                    <th className="th text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {o.lines.map((l) => (
                    <tr key={l.material}>
                      <td className="td">
                        <div className="font-medium text-ink-900">{l.name}</div>
                        {l.size ? <div className="text-[12px] font-medium text-ink-700">Size: {l.size}</div> : null}
                        <div className="font-mono text-[11.5px] text-ink-400">
                          {l.productId}
                          {l.billingType === "non-billable" && <span className="ml-1.5 text-pos">· non-billable</span>}
                        </div>
                      </td>
                      <td className="tdn">{withPieces(qtyDual(l.quantity, l.unit, l.name, l.countedUnit, l.countedUnitSize), l.pieces)}</td>
                      <td className="tdn">{inrRate(l.rate)}</td>
                      <td className="tdn font-medium">{inrExact(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex flex-col gap-1 border-t border-paper-200 px-3 py-2.5 text-[12.5px] text-ink-600">
                <div className="flex justify-between"><span>Subtotal</span><span className="tnum">{inrExact(subtotal)}</span></div>
                <div className="flex justify-between"><span>Freight</span><span className="tnum">{inrExact(freight)}</span></div>
                <div className="flex justify-between"><span>Taxable value</span><span className="tnum">{inrExact(taxable)}</span></div>
                <div className="flex justify-between"><span>{`SGST ${gstPercent / 2}% + CGST ${gstPercent / 2}%`}</span><span className="tnum">{inrExact(half * 2)}</span></div>
                <div className="flex justify-between border-t border-paper-200 pt-1.5 text-[13px] font-semibold text-ink-900">
                  <span>Grand total</span><span className="tnum">{inrExact(grand)}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-paper-200 pt-4">
              <Button variant="secondary" onClick={() => downloadPurchaseOrderPdf(o)}>
                <Download className="h-3.5 w-3.5" /> Download
              </Button>
              <Link href={`/procurement/${o._id}`} className="btn-primary">
                <FileText className="h-4 w-4" /> View full details
              </Link>
            </div>
          </div>
        )}
      </Modal>

      {/* Hidden print template for the Download button — portalled to body so the print CSS's
          absolute positioning is never clipped by the modal's own layout. */}
      {o &&
        typeof document !== "undefined" &&
        createPortal(
          <>
            <PurchaseOrderPrintStyle />
            <PurchaseOrderPaper order={o} />
          </>,
          document.body
        )}
    </>
  );
}
