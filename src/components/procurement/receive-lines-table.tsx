"use client";

import { AlertTriangle } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { PiecesInput } from "@/components/ui/pieces-input";
import type { DeliveryLine } from "@/lib/delivery-bill";
import { takesPieces } from "@/lib/pieces";

export interface ReceiveRow {
  l: DeliveryLine & { size?: string; productId?: string; billingType?: "billable" | "non-billable"; unit: string };
  key: string;
  ordered: number;
  received: number;
  balance: number;
  now: number;
}

/** The "how much arrived" table of the delivery dialog. */
export function ReceiveLinesTable({
  rows,
  receiveNow,
  setReceiveNow,
  piecesText,
  setPiecesNow,
  expectedFromInvoice,
  billedByKey,
  showBill,
}: {
  rows: ReceiveRow[];
  receiveNow: Record<string, string>;
  setReceiveNow: Dispatch<SetStateAction<Record<string, string>>>;
  piecesText: (r: ReceiveRow) => string;
  setPiecesNow: Dispatch<SetStateAction<Record<string, string>>>;
  expectedFromInvoice: (r: ReceiveRow) => number | null;
  billedByKey: Record<string, { qty: number; status: string }>;
  showBill: boolean;
}) {
  const anyPipe = rows.some((r) => takesPieces(r.l.unit, r.l.name));
  return (
    <div className="border border-paper-200 overflow-x-auto">
      <table className="w-full min-w-[560px]">
        <thead>
          <tr>
            <th className="th">Material</th>
            <th className="th w-16 text-right">Ordered</th>
            <th className="th w-24 text-right">Received</th>
            <th className="th w-24 text-right">Outstanding</th>
            {showBill && <th className="th w-28 text-right">On this bill</th>}
            <th className="th w-24 text-right">Receiving now</th>
            <th className="th w-14">Unit</th>
            {anyPipe && <th className="th w-28 text-right">Pieces</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.balance === 0 ? "opacity-50" : undefined}>
              <td className="px-2 py-1.5 text-[13px] text-ink-900">
                {r.l.name}
                {r.l.billingType === "non-billable" && <span className="ml-1.5 text-pos">· non-billable</span>}
                {r.l.size && <span className="text-ink-400"> · {r.l.size}</span>}
                {r.l.productId && <span className="block font-mono text-[11px] text-ink-400">{r.l.productId}</span>}
                {(() => {
                  const exp = expectedFromInvoice(r);
                  if (exp == null || r.balance === 0) return null;
                  const now = Number(receiveNow[r.key] ?? 0);
                  if (Math.abs(now - exp) < 1e-6) return null;
                  return (
                    <span className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-warn">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      {now < exp ? `Billed balance ${exp} — receiving less (short delivery?)` : `More than billed balance ${exp}`}
                    </span>
                  );
                })()}
              </td>
              <td className="px-2 py-1.5 text-right tnum text-[13px]">{r.ordered}</td>
              <td className="px-2 py-1.5 text-right tnum text-[13px] text-ink-500">{r.received}</td>
              <td className={"px-2 py-1.5 text-right tnum text-[13px] " + (r.balance > 0 ? "font-medium text-warn" : "text-ink-400")}>
                {r.balance}
              </td>
              {showBill && (
                <td className="px-2 py-1.5 text-right text-[12px]">
                  {(() => {
                    const b = billedByKey[r.key];
                    if (!b || r.balance === 0) return <span className="text-ink-300">—</span>;
                    const label = b.status === "full" ? "In full" : b.status === "partial" ? "Partly" : "Not on bill";
                    const tone = b.status === "full" ? "text-pos" : b.status === "partial" ? "text-warn" : "text-neg";
                    return (
                      <span className={tone}>
                        <span className="tnum">{b.qty}</span> · {label}
                      </span>
                    );
                  })()}
                </td>
              )}
              <td className="px-2 py-1.5">
                <input
                  type="number"
                  min={0}
                  max={r.balance}
                  step="any"
                  disabled={r.balance === 0}
                  value={receiveNow[r.key] ?? ""}
                  onChange={(e) => setReceiveNow((prev) => ({ ...prev, [r.key]: e.target.value }))}
                  className="field !py-1 !text-[13px] text-right w-24 ml-auto"
                  aria-label={`Receiving now — ${r.l.name}`}
                />
              </td>
              <td className="px-2 py-1.5 text-[12px] text-ink-500">{r.l.unit}</td>
              {anyPipe && (
                <td className="px-2 py-1.5 text-right">
                  {takesPieces(r.l.unit, r.l.name) && (
                    <PiecesInput
                      name={r.l.name}
                      value={piecesText(r)}
                      disabled={r.balance === 0}
                      onChange={(v) => setPiecesNow((p) => ({ ...p, [r.key]: v }))}
                      className="!w-16 !py-1 !text-[13px]"
                    />
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
