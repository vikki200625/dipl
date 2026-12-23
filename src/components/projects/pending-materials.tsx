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
      <div className="overflow-x-auto">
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
              const waiting = Math.round((r.pending - r.held) * 10000) / 10000;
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
                      {r.held > 0 && <Chip tone="blue">{qty(r.held, r.unit)} ready to send</Chip>}
                      {waiting > 0 && <Chip tone="amber">{qty(waiting, r.unit)} waiting for stock</Chip>}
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
