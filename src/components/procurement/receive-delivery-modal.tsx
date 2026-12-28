"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormInput } from "@/components/ui/form-field";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { ReceiveLinesTable } from "@/components/procurement/receive-lines-table";
import { DeliveryBillPanel, type ReadBill } from "@/components/procurement/delivery-bill-panel";
import { BillLineMatches } from "@/components/procurement/bill-line-matches";
import { allocateBill, emptyBill, invoiceLinesFor, type BillDraft, type BillLine } from "@/lib/delivery-bill";

export interface ReceiveLine {
  lineId?: string;
  material?: string;
  productId?: string;
  name: string;
  size?: string;
  unit: string;
  quantity: number;
  pieces?: number;
  receivedQty?: number;
  rate?: number;
  amount?: number;
  billingType?: "billable" | "non-billable";
}

export interface ReceiveOrder {
  _id: string;
  orderNo: string;
  vendor?: { _id?: string; vendorName?: string };
  lines: ReceiveLine[];
  gstPercent?: number;
  balanceExpectedDate?: string;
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
  mode = "deliver",
}: {
  order: ReceiveOrder | null;
  open: boolean;
  onClose: () => void;
  onDone?: () => void;
  sendingLabel?: string;
  /** "bill-only" adds a bill to goods that were already received, without recording a delivery. */
  mode?: "deliver" | "bill-only";
}) {
  if (!open || !order) return null;
  return (
    <ReceiveDeliveryModalInner
      key={`${order._id}-${mode}`}
      order={order}
      onClose={onClose}
      onDone={onDone}
      sendingLabel={sendingLabel}
      mode={mode}
    />
  );
}

function ReceiveDeliveryModalInner({
  order,
  onClose,
  onDone,
  sendingLabel,
  mode,
}: {
  order: ReceiveOrder;
  onClose: () => void;
  onDone?: () => void;
  sendingLabel?: string;
  mode: "deliver" | "bill-only";
}) {
  const billOnly = mode === "bill-only";
  const { data: session } = useSession();
  const [receiveNow, setReceiveNow] = useState<Record<string, string>>(() => initReceiving(order));
  const [piecesNow, setPiecesNow] = useState<Record<string, string>>({});
  const [invoicedByLine, setInvoicedByLine] = useState<Record<string, number>>({});
  const [invoicedByMaterial, setInvoicedByMaterial] = useState<Record<string, number>>({});
  const invoicePrefillRef = useRef(false);
  const [bill, setBill] = useState<BillDraft>(() => emptyBill(billOnly ? "manual" : "pdf"));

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
        // A bill is already on this order: don't offer to capture another one by default.
        if (!billOnly) setBill((b) => (b.invoiceNo || b.lines.length ? b : { ...b, mode: "later" }));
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
  }, [order, billOnly]);
  const [challanNumber, setChallanNumber] = useState("");
  const [receivedBy, setReceivedBy] = useState(() => session?.user?.name ?? "");
  const [receivedAt, setReceivedAt] = useState(todayStr());
  const [balanceDate, setBalanceDate] = useState(order.balanceExpectedDate?.slice(0, 10) ?? "");
  // Set once the bill has been saved, so a retry after a failed delivery does not save it twice.
  const [savedInvoiceId, setSavedInvoiceId] = useState("");
  const [billedByKey, setBilledByKey] = useState<Record<string, { qty: number; status: string }>>({});
  const nameFilled = useRef(false);
  // The session may load after the dialog opens; fill the receiver once, never over something typed.
  useEffect(() => {
    if (nameFilled.current || !session?.user?.name) return;
    nameFilled.current = true;
    setReceivedBy((cur) => cur || session.user!.name!);
  }, [session]);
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

  /** Typed pieces; until something is typed, a line arriving exactly as ordered shows the PO's own count. */
  const piecesText = (r: (typeof rows)[number]) =>
    piecesNow[r.key] ?? (r.l.pieces && r.received === 0 && r.now === r.ordered ? String(r.l.pieces) : "");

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
  const hasBill = bill.mode !== "later";

  /** A bill PDF was read: fill the quantities, the challan and the bill number from it. Everything stays editable. */
  function onRead(read: ReadBill) {
    setBill((b) => ({
      ...b,
      mode: "pdf",
      invoiceNo: read.invoiceNo ?? b.invoiceNo,
      billDate: read.invoiceDate?.slice(0, 10) ?? b.billDate,
      lines: read.lines,
      fileName: "Bill PDF read",
      warnings: read.warnings,
      notes: read.charges,
    }));
    if (read.challanNo) setChallanNumber((c) => c || read.challanNo!);
    applyBillLines(read.lines);
  }

  /** Spread the bill's quantities over the order's lines, after a PDF is read or an item is picked by hand. */
  function applyBillLines(billLines: BillLine[]) {
    const { byKey } = allocateBill(order.lines, billLines);
    const status: Record<string, { qty: number; status: string }> = {};
    byKey.forEach((r, key) => (status[key] = { qty: r.billedQty, status: r.status }));
    setBilledByKey(status);
    if (billOnly) return;
    setReceiveNow((prev) => {
      const next = { ...prev };
      order.lines.forEach((l, i) => {
        const key = keyOf(l, i);
        next[key] = String(byKey.get(key)?.billedQty ?? 0);
      });
      return next;
    });
  }

  /** Someone said which item on this order a bill line is. */
  function pickBillItem(index: number, material: string) {
    const lines = bill.lines.map((l, i) => (i === index ? { ...l, productId: material || undefined, matchKind: undefined } : l));
    setBill((b) => ({ ...b, lines }));
    applyBillLines(lines);
  }

  /** What the bill being saved should cover, per order line. */
  function coverQty(): Record<string, number> {
    const out: Record<string, number> = {};
    order.lines.forEach((l, i) => {
      const key = keyOf(l, i);
      if (billOnly) {
        // Goods already received that no earlier bill covers.
        const billed = (l.lineId ? invoicedByLine[l.lineId] : undefined) ?? 0;
        out[key] = Math.max(0, (l.receivedQty ?? 0) - billed);
      } else out[key] = Number(receiveNow[key] ?? 0) || 0;
    });
    return out;
  }

  async function saveBill(): Promise<string | null> {
    if (savedInvoiceId) return savedInvoiceId;
    if (!bill.invoiceNo.trim()) {
      setError("Enter the bill number — or choose “Bill not here yet” and add it later.");
      return null;
    }
    if (!receivedBy.trim()) {
      setError("Enter who received the goods — the bill record needs it.");
      return null;
    }
    const lines = invoiceLinesFor({ mode: bill.mode, bill: bill.lines, order: order.lines, coverQty: coverQty(), gstPercent: order.gstPercent ?? 18 });
    if (lines.length === 0) {
      setError(billOnly ? "There is nothing left on this order that a bill still needs to cover." : "None of the bill's items are linked to this order yet — pick the matching item next to each bill line, or type the bill in.");
      return null;
    }
    const res = await apiPost("/api/invoices", {
      invoiceNo: bill.invoiceNo.trim(),
      vendor: order.vendor?._id,
      purchaseOrder: order._id,
      date: bill.billDate || undefined,
      receivedBy: receivedBy.trim(),
      receivedAt: receivedAt || undefined,
      challanNumber: challanNumber.trim() || undefined,
      notes: bill.mode === "pdf" ? bill.notes : undefined,
      captureMethod: bill.mode === "pdf" && bill.lines.length ? "upload" : "manual",
      lines,
    });
    if (res.success === false) {
      setError(res.error?.message ?? "Could not save the bill.");
      return null;
    }
    const id = String(res.data?._id ?? "");
    setSavedInvoiceId(id);
    return id;
  }

  async function submit() {
    if (!order) return;
    setError("");

    if (hasBill && !billOnly && !bill.invoiceNo.trim() && !savedInvoiceId) {
      return setError("Enter the bill number — or choose “Bill not here yet” and add it later.");
    }

    if (billOnly) {
      setSaving(true);
      const id = await saveBill();
      setSaving(false);
      if (!id) return;
      onClose();
      onDone?.();
      return;
    }

    for (const r of rows) {
      if (r.now < 0) return setError("Quantities can't be negative.");
      if (r.now > r.balance + 1e-6)
        return setError(`Only ${r.balance} ${r.l.unit} of ${r.l.name} is still outstanding.`);
      if (parsePieces(piecesText(r)) === null) return setError(`${r.l.name}: ${PIECES_ERROR}.`);
    }

    const linePayload = rows
      .filter((r) => r.now > 1e-6 && r.l.lineId)
      .map((r) => ({ lineId: r.l.lineId!, quantity: r.now, ...(takesPieces(r.l.unit, r.l.name) ? { pieces: piecesText(r) } : {}) }));
    // Orders created before per-line ids existed can't address individual lines; receive everything.
    const payloadLines = rows.some((r) => r.l.lineId) ? linePayload : [];

    if (rows.some((r) => r.l.lineId) && payloadLines.length === 0)
      return setError("Enter how much of the order actually arrived.");
    if (isPartial && !balanceDate) return setError("This is a partial delivery — enter when the pending items are expected.");

    setSaving(true);
    // The bill is saved first: a duplicate or invalid bill is caught before any stock moves.
    let invoiceId = savedInvoiceId;
    if (hasBill) {
      const id = await saveBill();
      if (!id) {
        setSaving(false);
        return;
      }
      invoiceId = id;
    }
    const res = await apiPost(`/api/primary-orders/${order._id}/deliveries`, {
      ...(payloadLines.length ? { lines: payloadLines } : {}),
      challanNumber: challanNumber.trim() || undefined,
      receivedBy: receivedBy.trim() || undefined,
      receivedAt: receivedAt || undefined,
      ...(invoiceId ? { invoiceId } : {}),
      ...(isPartial && balanceDate ? { balanceExpectedDate: balanceDate } : {}),
    });
    setSaving(false);
    if (res.success === false)
      return setError(
        (res.error?.message ?? "Could not record the delivery.") +
          (invoiceId ? " The bill is already saved — press Confirm again to retry the delivery only." : "")
      );
    onClose();
    onDone?.();
  }

  const heading = billOnly ? `Add bill — ${order.orderNo}` : `Confirm delivery — ${order.orderNo}`;

  return (
    <Modal open={true} onClose={() => !saving && onClose()} title={heading} maxWidth="max-w-3xl">
      <div className="space-y-4">
        <p className="text-[13px] text-ink-500">
          Order <span className="font-medium text-ink-900">{order.orderNo}</span> from{" "}
          <span className="font-medium text-ink-900">{order.vendor?.vendorName ?? "vendor"}</span>.{" "}
          {billOnly
            ? "These goods are already received. Add the supplier bill that covers them."
            : `Mark how much actually arrived — anything left as 0 stays outstanding on this PO until the rest arrives. ${
                order.destination === "project" ? "What arrives now is sent to the project." : "What arrives now is added to inventory."
              }`}
        </p>

        <DeliveryBillPanel
          orderId={order._id}
          bill={bill}
          onChange={setBill}
          onRead={onRead}
          disabled={saving || !!savedInvoiceId}
          allowLater={!billOnly}
        />
        {bill.mode === "pdf" && bill.lines.length > 0 && (
          <BillLineMatches lines={bill.lines} order={order.lines} onPick={pickBillItem} disabled={saving || !!savedInvoiceId} />
        )}

        {!billOnly && (
          <>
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

            <ReceiveLinesTable
              rows={rows}
              receiveNow={receiveNow}
              setReceiveNow={setReceiveNow}
              piecesText={piecesText}
              setPiecesNow={setPiecesNow}
              expectedFromInvoice={expectedFromInvoice}
              billedByKey={billedByKey}
              showBill={bill.lines.length > 0}
            />
          </>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <FormInput label="Challan number" value={challanNumber} onChange={(e) => setChallanNumber(e.target.value)} placeholder="Supplier delivery note" />
          <FormInput label="Who received" value={receivedBy} onChange={(e) => setReceivedBy(e.target.value)} placeholder="Person at receiving end" />
          <FormInput label="Date received" type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} />
        </div>

        {!billOnly && isPartial && (
          <div className="rounded-lg border border-warn/40 bg-warn/5 p-3">
            <p className="mb-2 text-[12.5px] font-medium text-warn">
              Partial delivery — some items are still pending. When are they expected?
            </p>
            <div className="max-w-xs">
              <FormInput
                label="Pending items expected on"
                type="date"
                value={balanceDate}
                min={receivedAt || todayStr()}
                onChange={(e) => setBalanceDate(e.target.value)}
              />
            </div>
          </div>
        )}

        {!billOnly && receivingTotal > 0 && (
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
          <Button onClick={submit} disabled={saving || (!billOnly && receivingTotal <= 1e-6)}>
            <CheckCircle2 className="h-4 w-4" />
            {saving
              ? "Saving…"
              : billOnly
                ? "Save bill"
                : isPartial
                  ? sendingLabel ?? (hasBill ? "Confirm partial delivery & save bill" : "Confirm partial delivery")
                  : sendingLabel ?? (hasBill ? "Confirm delivery & save bill" : "Confirm delivery")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
