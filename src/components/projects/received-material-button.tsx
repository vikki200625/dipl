"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { useReceivedMaterial } from "@/hooks/use-received-material";
import { qtyDual, shortDate } from "@/lib/format";

const ITEMS_SHOWN = 5;

/** "Material received" notification: one entry per project, gone once that project is opened. */
export function ReceivedMaterialButton() {
  const projects = useReceivedMaterial();
  const [open, setOpen] = useState(false);
  if (projects.length === 0) return null;

  return (
    <>
      <Button variant="secondary" className="relative" onClick={() => setOpen(true)}>
        <Bell className="h-4 w-4" /> Material received
        <span className="absolute -top-2 -right-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-neg px-1 text-[11px] font-semibold text-paper-50 tnum">
          {projects.length}
          <span className="sr-only"> {projects.length === 1 ? "project" : "projects"}</span>
        </span>
      </Button>

      <Modal open={open} onClose={() => setOpen(false)} title="Material received">
        <p className="-mt-1.5 mb-4 text-[13px] text-ink-500">Open a project to clear its notification.</p>
        <div className="border border-paper-200 divide-y divide-paper-200">
          {projects.map((p) => (
            <Link key={p.id} href={`/projects/${p.id}`} className="group block px-4 py-3.5 hover:bg-paper-100 transition-colors">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-[11px] text-ink-400">{p.code}</div>
                  <div className="text-[14.5px] font-medium text-ink-900">{p.name}</div>
                </div>
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[12px] text-ink-500 group-hover:text-ink-900">
                  Open <ArrowUpRight className="h-3 w-3" />
                </span>
              </div>
              <ul className="mt-2 space-y-1.5">
                {p.items.slice(0, ITEMS_SHOWN).map((i) => (
                  <li key={i.materialId} className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className="min-w-0 text-ink-700">
                      {i.name}
                      {i.size && <span className="text-ink-400"> · {i.size}</span>}
                    </span>
                    <span className="shrink-0 text-right tnum">
                      <span className="font-medium text-ink-900">
                        {qtyDual(i.quantity, i.unit, i.name, i.countedUnit, i.countedUnitSize)}
                      </span>
                      <span className="text-[11.5px] text-ink-400"> · {shortDate(i.receivedAt)}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {p.items.length > ITEMS_SHOWN && (
                <div className="mt-1.5 text-[12px] text-ink-400">and {p.items.length - ITEMS_SHOWN} more</div>
              )}
            </Link>
          ))}
        </div>
      </Modal>
    </>
  );
}
