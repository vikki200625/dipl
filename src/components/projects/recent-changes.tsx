"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { apiFetch } from "@/hooks/use-api";
import { markReceivedMaterialSeen } from "@/hooks/use-received-material";
import { timeAgo } from "@/lib/format";
import type { RecentChange } from "@/server/services/project-changes";

const SHOWN = 5;

/**
 * What changed on this project lately, with the new ones marked. Showing it is what clears the
 * project's number for this user. Renders nothing until something has changed.
 */
export function RecentChanges({ projectId, refreshKey }: { projectId: string; refreshKey?: number }) {
  const [rows, setRows] = useState<RecentChange[]>([]);
  // Kept from the first load, so a refresh of the page's figures doesn't drop the marks mid-read.
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [all, setAll] = useState(false);

  useEffect(() => {
    apiFetch(`/api/projects/${projectId}/changes`)
      .then((j) => {
        if (!j.success) return;
        const list: RecentChange[] = j.data;
        setRows(list);
        setFresh((prev) => new Set([...prev, ...list.filter((r) => r.isNew).map((r) => r.id)]));
      })
      .catch(() => {})
      .finally(() => markReceivedMaterialSeen(projectId));
  }, [projectId, refreshKey]);

  if (rows.length === 0) return null;
  const visible = all ? rows : rows.slice(0, SHOWN);

  return (
    <section className="card overflow-hidden" aria-label="Recent changes">
      <div className="border-b border-paper-200 px-4 py-3">
        <h2 className="text-[14px] font-semibold text-ink-900">Recent changes</h2>
      </div>
      <ul className="divide-y divide-paper-200">
        {visible.map((r) => (
          <li key={r.id} className="flex items-start gap-3 px-4 py-2.5">
            <span className={clsx("mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full", fresh.has(r.id) ? "bg-neg" : "bg-paper-300")}>
              {fresh.has(r.id) && <span className="sr-only">New</span>}
            </span>
            <div className="min-w-0 sm:flex sm:flex-1 sm:items-baseline sm:justify-between sm:gap-4">
              <div className={clsx("text-[13px] text-ink-900", fresh.has(r.id) && "font-medium")}>{r.text}</div>
              <div className="shrink-0 text-[11.5px] text-ink-400">{[r.by, timeAgo(r.at)].filter(Boolean).join(" · ")}</div>
            </div>
          </li>
        ))}
      </ul>
      {rows.length > visible.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="w-full border-t border-paper-200 px-4 py-2.5 text-left text-[12px] text-ink-500 hover:bg-paper-100 hover:text-ink-900"
        >
          Show {rows.length - visible.length} more
        </button>
      )}
    </section>
  );
}
