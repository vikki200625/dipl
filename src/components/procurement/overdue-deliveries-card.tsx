"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { AlertOctagon, ArrowUpRight } from "lucide-react";
import { apiFetch } from "@/hooks/use-api";
import { OverdueDeliveriesModal } from "@/components/procurement/overdue-deliveries-modal";

/**
 * Small KPI card for orders past their expected delivery date and still not
 * marked delivered. Tapping it opens the overdue-deliveries modal.
 */
export function OverdueDeliveriesCard({ className }: { className?: string }) {
  const [state, setState] = useState<{ count: number; vendors: number } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    apiFetch("/api/primary-orders/overdue").then((j) => {
      if (!live || !j.success) return;
      const list = j.data as { vendor: { _id: string } | null }[];
      setState({ count: list.length, vendors: new Set(list.filter((o) => o.vendor).map((o) => o.vendor!._id)).size });
    });
    return () => {
      live = false;
    };
  }, []);

  const active = (state?.count ?? 0) > 0;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={clsx("card-pad block w-full text-left group transition-transform hover:-translate-y-0.5", className)}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="label">Overdue deliveries</div>
          <AlertOctagon className={clsx("h-4 w-4 shrink-0", active ? "text-neg" : "text-ink-400")} strokeWidth={1.7} />
        </div>
        <div className={clsx("mt-2 font-serif text-[30px] leading-none tnum", active ? "text-neg" : "text-ink-900")}>
          {state ? state.count : "—"}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2 text-[12px] text-ink-500 leading-snug">
          <span>
            {!state
              ? "Loading…"
              : active
                ? `Past expected delivery · ${state.vendors} vendor${state.vendors === 1 ? "" : "s"}`
                : "Nothing overdue"}
          </span>
          <ArrowUpRight className="h-3.5 w-3.5 text-ink-400 group-hover:text-ink-900 shrink-0" />
        </div>
      </button>
      {open && <OverdueDeliveriesModal onClose={() => setOpen(false)} />}
    </>
  );
}
