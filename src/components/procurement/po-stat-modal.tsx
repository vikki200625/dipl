"use client";

import { useEffect, useState } from "react";
import { OrdersBreakdownModal, type OrderBreakdownRow } from "@/components/procurement/orders-breakdown-modal";
import { purchaseOrderTotals, type PurchaseOrder } from "@/components/procurement/purchase-order-paper";
import { apiFetch } from "@/hooks/use-api";
import { inrPaise, shortDate } from "@/lib/format";

export type PoStatView = "issued" | "open" | "delivered";

const VIEWS: Record<PoStatView, { title: string; intro: string }> = {
  issued: { title: "Issued value", intro: "Every purchase order issued: items + freight + GST, added up. Drafts and deleted orders are left out." },
  open: { title: "Awaiting delivery", intro: "Orders placed and not fully delivered yet, at their full value incl. freight and GST." },
  delivered: { title: "Delivered", intro: "Orders received in full, at their value incl. freight and GST." },
};

function noteFor(view: PoStatView, o: PurchaseOrder) {
  if (view === "open") return `${o.status === "partial" ? "Partially delivered · " : ""}Expected ${shortDate(o.expectedDate)}`;
  if (view === "delivered") return `Ordered ${shortDate(o.orderDate ?? o.createdAt)}`;
  const t = purchaseOrderTotals(o);
  return `Items ${inrPaise(t.subtotal)}${t.freight ? ` + freight ${inrPaise(t.freight)}` : ""} + GST ${t.gstPercent}% ${inrPaise(t.half * 2)}`;
}

/** Every order, not just the first page: the list has to add up to the card. */
async function fetchAll(view: PoStatView): Promise<PurchaseOrder[]> {
  const all: PurchaseOrder[] = [];
  for (let page = 1; ; page++) {
    const j = await apiFetch(`/api/primary-orders?status=${view}&sort=orderDate&limit=500&page=${page}`);
    if (!j.success) throw new Error(j.error?.message ?? "Could not load the orders.");
    all.push(...j.data);
    if (j.data.length < 500) return all;
  }
}

/** The orders behind a card on the Procurement page. Mount it to open it. */
export function PoStatModal({ view, onClose }: { view: PoStatView; onClose: () => void }) {
  const [rows, setRows] = useState<OrderBreakdownRow[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetchAll(view)
      .then((orders) => {
        if (!live) return;
        setRows(
          orders.map((o) => ({
            id: o._id,
            orderNo: o.orderNo,
            vendor: o.vendor?.vendorName ?? "Vendor",
            destination: o.project?.name ?? "DIPL Godown",
            value: purchaseOrderTotals(o).grand,
            note: noteFor(view, o),
          }))
        );
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load the orders."));
    return () => {
      live = false;
    };
  }, [view]);

  return <OrdersBreakdownModal {...VIEWS[view]} rows={rows} error={error} onClose={onClose} />;
}
