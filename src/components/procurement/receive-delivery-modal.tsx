"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormInput } from "@/components/ui/form-field";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";

export interface ReceiveLine {
  lineId?: string;
  material?: string;
  productId?: string;
  name: string;
  size?: string;
  unit: string;
  quantity: number;
  receivedQty?: number;
  rate?: number;
  amount?: number;
  billingType?: "billable" | "non-billable";
}

export interface ReceiveOrder {
  _id: string;
  orderNo: string;
  vendor?: { vendorName?: string };
  lines: ReceiveLine[];
  totalAmount?: number;
  expectedDate?: string;
  destination?: "inventory" | "project";
  project?: { name?: string } | null;
  billingType?: "billable" | "non-billable";
}

const todayStr = () => new Date().toISOString().slice(0, 10);
const keyOf = (l: ReceiveLine, i: number) => l.lineId ?? `${l.material ?? l.name}-${i}`;

function initReceiving(order: ReceiveOrder): Record<string, string> {
  const init: Record<string, string> = {};
  order.lines.forEach((l, i) => {
    const balance = Math.max(0, (l.quantity ?? 0) - (l.receivedQty ?? 0));
    init[keyOf(l, i)] = String(balance);
  });
  return init;
}

/**
 * Confirm a delivery against a purchase order. Because a vendor can ship
 * some of what was ordered, each item has a "Receiving now" quantity — leave
 * anything not delivered as 0; it stays outstanding on the PO.
 */
export function ReceiveDeliveryModal({
  order,
  open,
  onClose,
  onDone,
  sendingLabel,
}: {
  order: ReceiveOrder | null;
  open: boolean;
  onClose: () => void;
  onDone?: () => void;
  sendingLabel?: string;
}) {
  if (!open || !order) return null;
  return (
    <ReceiveDeliveryModalInner
      key={order._id}
      order={order}
      onClose={onClose}
      onDone={onDone}
      sendingLabel={sendingLabel}
    />
  );
}

function ReceiveDeliveryModalInner({
  order,
  onClose,
  onDone,
  sendingLabel,
}: {
  order: ReceiveOrder;
  onClose: () => void;
  onDone?: () => void;
  sendingLabel?: string;
}) {
  const [receiveNow, setReceiveNow] = useState<Record<string, string>>(() => initReceiving(order));
  const [invoicedByLine, setInvoicedByLine] = useState<Record<string, number>>({});
  const [invoicedByMaterial, setInvoicedByMaterial] = useState<Record<string, number>>({});
  const invoicePrefillRef = useRef(false);

  // Prefill "Receiving now" from the captured invoice(s) for this order: what
  // the vendor billed per line (summed across invoices), capped at what's
  // still outstanding. Lines with no invoice keep the full-balance default.
  useEffect(() => {
    if (invoicePrefillRef.current) return;
    invoicePrefillRef.current = true;
    apiFetch(`/api/invoices?primaryOrder=${order._id}&limit=100`)
      .then((j) => {
        if (!j.success || !Array.isArray(j.data)) return;
        const byLine: Record<string, number> = {};
        const byMaterial: Record<string, number> = {};
        for (const inv of j.data) {
          for (const l of inv.lines ?? []) {
            const qty = Number(l.quantity) || 0;
            if (!(qty > 0)) continue;
            if (l.primaryOrderLine) byLine[String(l.primaryOrderLine)] = (byLine[String(l.primaryOrderLine)] ?? 0) + qty;
            const pid = typeof l.product === "object" && l.product !== null ? String(l.product._id ?? "") : String(l.product ?? "");
            if (pid) byMaterial[pid] = (byMaterial[pid] ?? 0) + qty;
          }
        }
        if (Object.keys(byLine).length === 0 && Object.keys(byMaterial).length === 0) return;
        setInvoicedByLine(byLine);
        setInvoicedByMaterial(byMaterial);
        setReceiveNow((prev) => {
          const next = { ...prev };
          order.lines.forEach((l, i) => {
            const key = keyOf(l, i);
            const balance = Math.max(0, (l.quantity ?? 0) - (l.receivedQty ?? 0));
            const invoiced = (l.lineId ? byLine[l.lineId] : undefined) ?? (l.material ? byMaterial[l.material] : undefined);
            if (invoiced != null) next[key] = String(Math.min(balance, Math.max(0, invoiced - (l.receivedQty ?? 0))));
          });
          return next;
        });
      })
      .catch(() => {});
  }, [order]);
  const [challanNumber, setChallanNumber] = useState("");
  const [receivedBy, setReceivedBy] = useState("");
  const [receivedAt, setReceivedAt] = useState(todayStr());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const rows = useMemo(() => {
    if (!order) return [];
    return order.lines.map((l, i) => {
      const key = keyOf(l, i);
      const ordered = l.quantity ?? 0;
      const received = l.receivedQty ?? 0;
      const balance = Math.max(0, ordered - received);
      const now = Number(receiveNow[key] ?? 0);
      return { l, key, ordered, received, balance, now };
    });
  }, [order, receiveNow]);

  const invoicedFor = (r: (typeof rows)[number]) =>
    (r.l.lineId ? invoicedByLine[r.l.lineId] : undefined) ?? (r.l.material ? invoicedByMaterial[r.l.material] : undefined);
  /** What this delivery should receive if it exactly matches the bill balance for the line. */
  const expectedFromInvoice = (r: (typeof rows)[number]) => {
    const invoiced = invoicedFor(r);
    if (invoiced == null) return null;
    return Math.min(r.balance, Math.max(0, invoiced - r.received));
  };
  const anyInvoiced = rows.some((r) => expectedFromInvoice(r) != null);

  /** Nothing is missing — receive the full outstanding balance on every line in one click. */
  function receiveAll() {
    setReceiveNow((prev) => {
      const next = { ...prev };
      rows.forEach((r) => {
        next[r.key] = String(r.balance);
      });
      return next;
    });
  }

  /** Back to the captured-invoice quantities (where an invoice covers the line). */
  function useInvoicedQuantities() {
    setReceiveNow((prev) => {
      const next = { ...prev };
      rows.forEach((r) => {
        next[r.key] = String(expectedFromInvoice(r) ?? r.balance);
      });
      return next;
    });
  }

  const receivingTotal = rows.reduce((s, r) => s + (Number.isFinite(r.now) ? r.now : 0), 0);
  const isPartial = rows.some((r) => r.balance > 0 && (Number(receiveNow[r.key] ?? 0) || 0) < r.balance);
  const valueOfReceiving = rows.reduce((s, r) => s + r.now * (r.l.rate ?? 0), 0);

  async function submit() {
    if (!order) return;
    setError("");

    for (const r of rows) {
      if (r.now < 0) return setError("Quantities can't be negative.");
      if (r.now > r.balance + 1e-6)
        return setError(`Only ${r.balance} ${r.l.unit} of ${r.l.name} is still outstanding.`);
    }

    const linePayload = rows
      .filter((r) => r.now > 1e-6 && r.l.lineId)
      .map((r) => ({ lineId: r.l.lineId!, quantity: r.now }));
    // Orders created before per-line ids existed can't address individual lines; receive everything.
    const payloadLines = rows.some((r) => r.l.lineId) ? linePayload : [];

    if (rows.some((r) => r.l.lineId) && payloadLines.length === 0)
      return setError("Enter how much of the order actually arrived.");

    setSaving(true);
    const res = await apiPost(`/api/primary-orders/${order._id}/deliveries`, {
      ...(payloadLines.length ? { lines: payloadLines } : {}),
      challanNumber: challanNumber.trim() || undefined,
      receivedBy: receivedBy.trim() || undefined,
      receivedAt: receivedAt || undefined,
    });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not record the delivery.");
    onClose();
    onDone?.();
  }

  return (
    <Modal open={true} onClose={() => !saving && onClose()} title={`Confirm delivery — ${order.orderNo}`} maxWidth="max-w-3xl">
      <div className="space-y-4">
        <p className="text-[13px] text-ink-500">
          Order <span className="font-medium text-ink-900">{order.orderNo}</span> from{" "}
          <span className="font-medium text-ink-900">{order.vendor?.vendorName ?? "vendor"}</span>. Mark how much actually
          arrived — anything left as 0 stays outstanding on this PO until the rest arrives.
          {order.destination === "project"
            ? " What arrives now is sent to the project."
            : " What arrives now is added to inventory."}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={receiveAll}>
            Receive all — full outstanding
          </Button>
          {anyInvoiced && (
            <Button size="sm" variant="secondary" onClick={useInvoicedQuantities}>
              Use invoiced quantities
            </Button>
          )}
          {anyInvoiced && (
            <span className="text-[12px] text-ink-400">Prefilled from the captured invoice — adjust a line if less arrived.</span>
          )}
        </div>

        <div className="border border-paper-200 overflow-x-auto">
          <table className="w-full min-w-[560px]">
            <thead>
              <tr>
                <th className="th">Material</th>
                <th className="th w-16 text-right">Ordered</th>
                <th className="th w-24 text-right">Received</th>
                <th className="th w-24 text-right">Outstanding</th>
                <th className="th w-24 text-right">Receiving now</th>
                <th className="th w-14">Unit</th>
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
                  <td className="px-2 py-1.5">
                    <input
                      type="number"
                      min={0}
                      max={r.balance}
                      step="1"
                      disabled={r.balance === 0}
                      value={receiveNow[r.key] ?? ""}
                      onChange={(e) => setReceiveNow((prev) => ({ ...prev, [r.key]: e.target.value }))}
                      className="field !py-1 !text-[13px] text-right w-24 ml-auto"
                      aria-label={`Receiving now — ${r.l.name}`}
                    />
                  </td>
                  <td className="px-2 py-1.5 text-[12px] text-ink-500">{r.l.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <FormInput label="Challan number" value={challanNumber} onChange={(e) => setChallanNumber(e.target.value)} placeholder="Supplier delivery note" />
          <FormInput label="Who received" value={receivedBy} onChange={(e) => setReceivedBy(e.target.value)} placeholder="Person at receiving end" />
          <FormInput label="Date received" type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} />
        </div>

        {receivingTotal > 0 && (
          <p className="text-[12px] text-ink-400">
            Receiving now: {receivingTotal} unit{receivingTotal === 1 ? "" : "s"}
            {valueOfReceiving > 0 ? ` · ${inr(valueOfReceiving)} (before tax)` : ""}
            {order.expectedDate && shortDate(order.expectedDate) ? ` · expected ${shortDate(order.expectedDate)}` : ""}
          </p>
        )}

        {error && <p className="text-[13px] text-neg">{error}</p>}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving || receivingTotal <= 1e-6}>
            <CheckCircle2 className="h-4 w-4" />
            {saving
              ? "Recording…"
              : isPartial
                ? sendingLabel ?? "Confirm partial delivery"
                : sendingLabel ?? "Confirm delivery"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
