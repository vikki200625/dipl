"use client";

import { useEffect, useRef, useState } from "react";
import { Bell, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, qtyDual, shortDate } from "@/lib/format";
import { rowQty } from "@/lib/pieces";

interface PendingDispatch {
  _id: string;
  productId: string;
  quantity: number;
  pieces?: number;
  piecesFor?: number;
  rate: number;
  value: number;
  date: string;
  project?: { _id: string; projectId: string; name: string };
  material?: { name: string; size?: string; make?: string; unit: string; countedUnit?: string; countedUnitSize?: number };
}

/**
 * Dispatches already out of the warehouse, waiting on site-delivery
 * confirmation — tap "Deliver" to add the quantity to that project's
 * Allocated total.
 */
export function PendingDeliveriesBell() {
  const canReceive = usePermission("inventory.receive");
  const canRequest = usePermission("purchase_request.create");
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PendingDispatch[]>([]);
  const [delivering, setDelivering] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [receivedNow, setReceivedNow] = useState("");
  const [error, setError] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);

  function load() {
    apiFetch("/api/dispatches/pending").then((j) => {
      if (j.success) setItems(j.data.items);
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

  async function deliver(id: string, quantity: number) {
    setDelivering(id);
    setError("");
    const res = await apiPatch(`/api/dispatches/${id}/deliver`, { quantity });
    setDelivering(null);
    if (res.success === false) return setError(res.error?.message ?? "Could not confirm the delivery.");
    setEditing(null);
    load();
  }

  const count = items.length;

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="relative inline-flex items-center justify-center h-9 w-9 border border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900 hover:bg-paper-100 transition-colors"
        aria-label="Dispatches awaiting delivery"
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
          <div className="px-4 py-2.5 border-b border-paper-200 flex items-center justify-between">
            <span className="text-[13px] font-semibold text-ink-900">In transit to site</span>
            <span className="text-[11.5px] text-ink-400">{count} pending</span>
          </div>

          {count === 0 ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-ink-400">Nothing dispatched is awaiting delivery.</div>
          ) : (
            items.map((d) => (
              <div key={d._id} className="px-4 py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink-900 truncate">
                      {d.material?.name ?? d.productId}
                      {d.material?.size && <span className="text-ink-400"> · {d.material.size}</span>}
                    </div>
                    <div className="text-[11.5px] text-ink-400">
                      {d.project?.name ?? "—"} ·{" "}
                      {d.pieces ? rowQty(d, d.material?.unit) : qtyDual(d.quantity, d.material?.unit ?? "", d.material?.name, d.material?.countedUnit, d.material?.countedUnitSize)} ·{" "}
                      {inr(d.value)} · {shortDate(d.date)}
                    </div>
                  </div>
                  {(canReceive || canRequest) && editing !== d._id && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditing(d._id);
                        setReceivedNow(String(d.quantity));
                        setError("");
                      }}
                    >
                      <Truck className="h-3.5 w-3.5" /> Deliver
                    </Button>
                  )}
                </div>
                {editing === d._id && (
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      max={d.quantity}
                      step="1"
                      value={receivedNow}
                      onChange={(e) => setReceivedNow(e.target.value)}
                      className="field !py-1 !text-[13px] w-24"
                      aria-label={`Quantity received — ${d.material?.name ?? d.productId}`}
                    />
                    <span className="text-[11.5px] text-ink-400">
                      of {d.pieces ? rowQty(d, d.material?.unit) : qtyDual(d.quantity, d.material?.unit ?? "", d.material?.name, d.material?.countedUnit, d.material?.countedUnitSize)} sent
                    </span>
                    <Button size="sm" onClick={() => deliver(d._id, Number(receivedNow))} disabled={delivering === d._id}>
                      {delivering === d._id ? "…" : "Confirm"}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => setEditing(null)} disabled={delivering === d._id}>
                      Cancel
                    </Button>
                  </div>
                )}
                {editing === d._id && error && <p className="mt-1 text-[11.5px] text-neg">{error}</p>}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
