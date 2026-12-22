"use client";

import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import Link from "next/link";
import { Bell, FileText, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReceiveDeliveryModal, type ReceiveOrder } from "@/components/procurement/receive-delivery-modal";
import { Meter } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";

interface OrderLine {
  lineId?: string;
  material: string;
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  receivedQty?: number;
  rate: number;
  amount: number;
}

interface IncomingOrder {
  _id: string;
  orderNo: string;
  vendor?: { vendorName: string };
  lines: OrderLine[];
  totalAmount: number;
  expectedDate: string;
  createdAt: string;
  status: string;
  destination: "inventory" | "project";
  project?: { _id: string; projectId: string; name: string };
  billingType?: "billable" | "non-billable";
}

/** How close an order is to its expected delivery date. */
function deliveryProgress(order: IncomingOrder) {
  const ordered = new Date(order.createdAt).getTime();
  const expected = new Date(order.expectedDate).getTime();
  const now = Date.now();
  const span = expected - ordered;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((now - ordered) / span) * 100)) : 100;
  const daysLeft = Math.ceil((expected - now) / 86_400_000);
  const overdue = now > expected;

  let label: string;
  let tone: "brand" | "warn" | "neg";
  if (overdue) {
    label = `Overdue by ${Math.abs(daysLeft)}d`;
    tone = "neg";
  } else if (daysLeft === 0) {
    label = "Arriving today";
    tone = "warn";
  } else if (daysLeft <= 2) {
    label = `Arriving in ${daysLeft}d`;
    tone = "warn";
  } else {
    label = `Arriving in ${daysLeft}d`;
    tone = "brand";
  }
  return { pct: overdue ? 100 : pct, label, tone };
}

export function IncomingOrdersBell({ onDelivered }: { onDelivered?: () => void }) {
  const [open, setOpen] = useState(false);
  const [orders, setOrders] = useState<IncomingOrder[]>([]);
  const [receiveOrder, setReceiveOrder] = useState<IncomingOrder | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  function load() {
    // Both destinations: an order "direct to project" still needs someone to confirm the
    // vendor shipped it before it can show up as "in transit" on that project's own page.
    apiFetch("/api/primary-orders?status=open&sort=expectedDate&limit=50").then((j) => {
      if (j.success) setOrders(j.data);
    });
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const count = orders.length;

  return (
    <>
      <div className="relative" ref={boxRef}>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="relative inline-flex items-center justify-center h-9 w-9 border border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900 hover:bg-paper-100 transition-colors"
          aria-label="Incoming orders"
        >
          <Bell className="h-4 w-4" />
          {count > 0 && (
            <span className="absolute -top-1.5 -right-1.5 inline-flex items-center justify-center h-4 min-w-4 px-1 rounded-full bg-neg text-paper-50 text-[10px] font-semibold tabular-nums">
              {count}
            </span>
          )}
        </button>

        {open && (
          <div className="absolute right-0 z-30 mt-2 w-[380px] max-h-[28rem] overflow-y-auto card shadow-lg divide-y divide-paper-200">
            <div className="px-4 py-2.5 border-b border-paper-200 flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-ink-900">Incoming orders</span>
              <div className="flex items-center gap-2">
                <span className="text-[11.5px] text-ink-400">{count} pending</span>
                <Link href="/procurement/incoming" className="link text-[11.5px] whitespace-nowrap">
                  View in detail
                </Link>
              </div>
            </div>
            {count === 0 ? (
              <div className="px-4 py-8 text-center text-[12.5px] text-ink-400">
                Nothing on order right now.
              </div>
            ) : (
              orders.map((o) => {
                const { pct, label, tone } = deliveryProgress(o);
                return (
                  <div key={o._id} className="px-4 py-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-ink-900 truncate">
                          {o.vendor?.vendorName ?? "Vendor"}
                        </div>
                        <div className="text-[11.5px] text-ink-400">
                          {o.orderNo} · {o.lines.length} item{o.lines.length === 1 ? "" : "s"} · {inr(o.totalAmount)}
                        </div>
                        <div className="text-[11px] text-ink-500 truncate">
                          → {o.destination === "project" ? o.project?.name ?? "Project" : "DIPL Godown"}
                          {o.billingType === "non-billable" && <span className="ml-1.5 text-pos">· DIPL cost</span>}
                        </div>
                      </div>
                      <span
                        className={clsx(
                          "shrink-0 text-[11px] font-medium whitespace-nowrap",
                          tone === "neg" && "text-neg",
                          tone === "warn" && "text-warn",
                          tone === "brand" && "text-ink-500"
                        )}
                      >
                        {label}
                      </span>
                    </div>
                    <Meter pct={pct} tone={tone} />
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-ink-400">Expected {shortDate(o.expectedDate)}</span>
                      <div className="flex items-center gap-1.5">
                        <Link href={`/procurement/${o._id}`} className="btn-ghost !px-2.5 !py-1 !text-[12px] justify-center">
                          <FileText className="h-3.5 w-3.5" /> View PO
                        </Link>
                        <Button size="sm" variant="secondary" onClick={() => setReceiveOrder(o)}>
                          <Truck className="h-3.5 w-3.5" /> Delivered
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* ── Confirm delivery modal ── */}
      <ReceiveDeliveryModal
        order={receiveOrder as ReceiveOrder | null}
        open={!!receiveOrder}
        onClose={() => setReceiveOrder(null)}
        onDone={() => {
          load();
          onDelivered?.();
        }}
      />
    </>
  );
}
