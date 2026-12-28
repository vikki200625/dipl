"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PackageCheck, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import { qtyDual, shortDate } from "@/lib/format";
import { rowQty } from "@/lib/pieces";

interface PendingDispatch {
  _id: string;
  productId: string;
  quantity: number;
  pieces?: number;
  piecesFor?: number;
  date: string;
  material?: { name: string; size?: string; unit: string; countedUnit?: string; countedUnitSize?: number };
}

/**
 * Materials dispatched to this project that are still "in transit" — stock
 * already left the warehouse, but Allocated only counts them once someone
 * here confirms they actually arrived at site.
 */
export function MaterialArrivedButton({
  projectId,
  refreshKey,
  prominent,
  onArrived,
}: {
  projectId: string;
  refreshKey?: number;
  /** Full-width, for the top of the project page on phones. */
  prominent?: boolean;
  onArrived: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PendingDispatch[]>([]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [receivedNow, setReceivedNow] = useState("");
  const [error, setError] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    apiFetch(`/api/dispatches/pending?project=${projectId}`).then((j) => {
      if (j.success) setItems(j.data.items);
    });
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  async function confirm(id: string, quantity: number) {
    setConfirming(id);
    setError("");
    const res = await apiPatch(`/api/dispatches/${id}/deliver`, { quantity });
    setConfirming(null);
    if (res.success === false) return setError(res.error?.message ?? "Could not confirm the delivery.");
    setEditing(null);
    load();
    onArrived();
  }

  const count = items.length;
  if (count === 0) return null;

  return (
    <div className={prominent ? "relative col-span-2" : "relative"} ref={boxRef}>
      <Button variant="secondary" size={prominent ? "md" : "sm"} className={prominent ? "w-full !py-3" : undefined} onClick={() => setOpen((o) => !o)}>
        <Truck className="h-3.5 w-3.5" /> Material arrived
        <span className="inline-flex items-center justify-center h-4 min-w-4 px-1 rounded-full bg-warn text-paper-50 text-[10px] font-semibold tabular-nums">
          {count}
        </span>
      </Button>

      {open && (
        <div className={`absolute right-0 z-30 mt-2 max-h-[22rem] ${prominent ? "w-full" : "w-[360px] max-w-[calc(100vw-2rem)]"} overflow-y-auto card shadow-lg divide-y divide-paper-200`}>
          <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
            In transit to this site
          </div>
          {items.map((d) => (
            <div key={d._id} className="px-4 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink-900 truncate">
                    {d.material?.name ?? d.productId}
                    {d.material?.size && <span className="text-ink-400"> · {d.material.size}</span>}
                  </div>
                  <div className="text-[11.5px] text-ink-400">
                    {d.pieces ? rowQty(d, d.material?.unit) : qtyDual(d.quantity, d.material?.unit ?? "", d.material?.name, d.material?.countedUnit, d.material?.countedUnitSize)} ·
                    dispatched {shortDate(d.date)}
                  </div>
                </div>
                {editing !== d._id && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setEditing(d._id);
                      setReceivedNow(String(d.quantity));
                      setError("");
                    }}
                  >
                    <PackageCheck className="h-3.5 w-3.5" /> Arrived
                  </Button>
                )}
              </div>
              {editing === d._id && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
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
                  <Button size="sm" onClick={() => confirm(d._id, Number(receivedNow))} disabled={confirming === d._id}>
                    {confirming === d._id ? "…" : "Confirm"}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setEditing(null)} disabled={confirming === d._id}>
                    Cancel
                  </Button>
                </div>
              )}
              {editing === d._id && error && <p className="mt-1 text-[11.5px] text-neg">{error}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
