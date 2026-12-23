"use client";

import { useEffect, useState } from "react";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { qty, shortDate } from "@/lib/format";

interface Row {
  _id: string;
  name: string;
  productId: string;
  size?: string;
  unit: string;
  pending: number;
  held: number;
  sent: number;
  expectedDate?: string;
}

function StockChips({ r }: { r: Row }) {
  const waiting = Math.round((r.pending - r.held) * 10000) / 10000;
  return (
    <>
      {r.held > 0 && <Chip tone="blue">{qty(r.held, r.unit)} ready to send</Chip>}
      {waiting > 0 && <Chip tone="amber">{qty(waiting, r.unit)} waiting for stock</Chip>}
    </>
  );
}

/** What this project asked for and hasn't been sent yet. Renders nothing when all of it has gone. */
export function PendingMaterials({ projectId, refreshKey }: { projectId: string; refreshKey?: number }) {
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    apiFetch(`/api/projects/${projectId}/pending-materials`).then((j) => j.success && setRows(j.data));
  }, [projectId, refreshKey]);
  if (rows.length === 0) return null;

  return (
    <section className="card overflow-hidden" aria-label="Pending materials">
      <div className="border-b border-paper-200 px-4 py-3">
        <h2 className="text-[14px] font-semibold text-ink-900">Pending materials</h2>
        <p className="text-[12px] text-ink-500">Requested for this project and not sent yet.</p>
      </div>
      <ul className="divide-y divide-paper-200 sm:hidden">
        {rows.map((r) => (
          <li key={r._id} className="px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 text-[13.5px] font-medium leading-snug text-ink-900">
                {r.name}
                {r.size && <span className="font-normal text-ink-500"> · {r.size}</span>}
              </div>
              <span className="shrink-0 text-[13.5px] font-semibold tnum text-ink-900">{qty(r.pending, r.unit)}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-500">
              <StockChips r={r} />
              {r.expectedDate && <span>Needed by {shortDate(r.expectedDate)}</span>}
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[520px]">
          <thead>
            <tr>
              <th className="th">Material</th>
              <th className="th text-right">Sent so far</th>
              <th className="th text-right">Pending</th>
              <th className="th">Status</th>
              <th className="th text-right">Needed by</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              return (
                <tr key={r._id}>
                  <td className="td">
                    <div className="text-[13px] font-medium text-ink-900">{r.name}</div>
                    <div className="text-[11px] text-ink-400">
                      <span className="font-mono">{r.productId}</span>
                      {r.size && ` · ${r.size}`}
                    </div>
                  </td>
                  <td className="tdn text-ink-500">{r.sent > 0 ? qty(r.sent, r.unit) : "—"}</td>
                  <td className="tdn font-semibold">{qty(r.pending, r.unit)}</td>
                  <td className="td">
                    <div className="flex flex-wrap gap-1">
                      <StockChips r={r} />
                    </div>
                  </td>
                  <td className="tdn text-ink-500">{r.expectedDate ? shortDate(r.expectedDate) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
