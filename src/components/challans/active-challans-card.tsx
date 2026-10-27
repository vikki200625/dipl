"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { ArrowUpRight, Truck } from "lucide-react";
import { apiFetch } from "@/hooks/use-api";
import { AttentionDot } from "@/components/ui/attention-dot";
import { ActiveChallansModal } from "@/components/challans/active-challans-modal";

/**
 * KPI card for challans whose goods are still in transit. While there are any,
 * it glows and blinks for attention; tapping it opens the active-challans modal.
 */
export function ActiveChallansCard({ className }: { className?: string }) {
  const [state, setState] = useState<{ count: number; materials: number; projects: number } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    apiFetch("/api/challans/active").then((j) => {
      if (!live || !j.success) return;
      const list = j.data as { lines: unknown[]; project: { _id: string } }[];
      setState({
        count: list.length,
        materials: list.reduce((s, c) => s + c.lines.length, 0),
        projects: new Set(list.map((c) => c.project._id)).size,
      });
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
        className={clsx(
          "card-pad !p-6 block w-full text-left group transition-transform hover:-translate-y-0.5",
          active && "attention-card",
          className
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="label !text-[12px] flex items-center gap-2">
            {active && <AttentionDot className="h-2.5 w-2.5" />}
            Active challans
          </div>
          <Truck className={clsx("h-5 w-5 shrink-0", active ? "text-warn" : "text-ink-400")} strokeWidth={1.7} />
        </div>
        <div className={clsx("mt-3 font-serif text-[38px] leading-none tnum", active ? "text-warn" : "text-ink-900")}>
          {state ? state.count : "—"}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 text-[13px] text-ink-500 leading-snug">
          <span>
            {!state
              ? "Loading…"
              : active
                ? `${state.materials} material${state.materials === 1 ? "" : "s"} on the road · ${state.projects} project${state.projects === 1 ? "" : "s"}`
                : "Nothing in transit"}
          </span>
          <ArrowUpRight className="h-4 w-4 text-ink-400 group-hover:text-ink-900 shrink-0" />
        </div>
      </button>
      {open && <ActiveChallansModal onClose={() => setOpen(false)} />}
    </>
  );
}
