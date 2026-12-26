"use client";

import { useRef, useState } from "react";
import { AlertTriangle, FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormInput } from "@/components/ui/form-field";
import { clsx } from "clsx";
import { inrExact } from "@/lib/format";
import type { BillDraft, BillLine, BillMode } from "@/lib/delivery-bill";

/** What a PDF read gives back, in the shape the dialog needs. */
export interface ReadBill {
  invoiceNo?: string;
  invoiceDate?: string;
  challanNo?: string;
  lines: BillLine[];
  warnings: string[];
  notes: string[];
  /** Freight and the like, worded for the saved bill. */
  charges?: string;
}

const MODES: { id: BillMode; label: string }[] = [
  { id: "pdf", label: "Upload bill PDF" },
  { id: "manual", label: "Type it in" },
  { id: "later", label: "Bill not here yet" },
];

/**
 * The supplier-bill part of the delivery dialog: read it from a PDF, type it in, or leave it for later.
 * Reading a PDF fills the form but never locks it — every field stays editable.
 */
export function DeliveryBillPanel({
  orderId,
  bill,
  onChange,
  onRead,
  disabled,
  allowLater = true,
}: {
  orderId: string;
  bill: BillDraft;
  onChange: (next: BillDraft) => void;
  onRead: (read: ReadBill) => void;
  disabled?: boolean;
  /** Offer “Bill not here yet” (not when the whole point is to add the bill). */
  allowLater?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState("");

  async function upload(file: File) {
    setReading(true);
    setNote("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("primaryOrder", orderId);
      const res = await fetch("/api/invoices/upload", { method: "POST", body: fd });
      const json = await res.json().catch(() => null);
      if (!json || json.success === false) {
        setNote(json?.error?.message ?? `Could not read that PDF (server replied ${res.status}). You can type the bill in instead.`);
        return;
      }
      const d = json.data as {
        parsed: { invoiceNo?: string; invoiceDate?: string; challanNo?: string; charges?: { name: string; amount: number }[]; warnings?: string[] };
        lines: { productId?: string; description?: string; matchedName?: string; matchKind?: string; quantity: number; rate: number; gstPercent: number }[];
        notes?: string[];
      };
      const lines: BillLine[] = d.lines.map((l) => ({
        productId: l.productId,
        description: l.description,
        matchedName: l.matchedName,
        matchKind: l.matchKind,
        quantity: Number(l.quantity) || 0,
        rate: Number(l.rate) || 0,
        gstPercent: Number.isFinite(Number(l.gstPercent)) ? Number(l.gstPercent) : 18,
      }));
      const warnings = d.parsed.warnings ?? [];
      const notes = d.notes ?? [];
      const charges = d.parsed.charges?.length ? `Charges not in the items: ${d.parsed.charges.map((c) => `${c.name} ${inrExact(c.amount)}`).join(", ")}` : undefined;
      onRead({ invoiceNo: d.parsed.invoiceNo, invoiceDate: d.parsed.invoiceDate, challanNo: d.parsed.challanNo, lines, warnings, notes, charges });
      setNote([`Read ${lines.length} item${lines.length === 1 ? "" : "s"} from the bill — check the quantities below.`, ...notes].join(" "));
    } catch {
      setNote("Could not read that PDF. You can type the bill in instead.");
    } finally {
      setReading(false);
    }
  }

  const setMode = (mode: BillMode) => onChange({ ...bill, mode });

  return (
    <div className="space-y-3 rounded-lg border border-paper-200 bg-paper-100/50 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-400">Supplier bill</span>
        {MODES.filter((m) => allowLater || m.id !== "later").map((m) => (
          <button
            key={m.id}
            type="button"
            disabled={disabled}
            onClick={() => setMode(m.id)}
            className={clsx(
              "rounded-md border px-2.5 py-1 text-[12.5px] transition-colors",
              bill.mode === m.id ? "border-brand-600 bg-brand-50 font-medium text-brand-700" : "border-paper-200 bg-white text-ink-500 hover:bg-paper-100"
            )}
          >
            {m.label}
          </button>
        ))}
      </div>

      {bill.mode === "pdf" && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
          <Button size="sm" variant="secondary" disabled={disabled || reading} onClick={() => fileRef.current?.click()}>
            <FileUp className="h-3.5 w-3.5" /> {reading ? "Reading the bill…" : bill.fileName ? "Upload a different PDF" : "Choose PDF"}
          </Button>
          {bill.fileName && <span className="text-[12px] text-ink-500">{bill.fileName}</span>}
          {!bill.fileName && !reading && <span className="text-[12px] text-ink-400">Fills the quantities, bill number, challan and date. You can still edit them.</span>}
        </div>
      )}

      {note && <p className="text-[12px] text-ink-500">{note}</p>}
      {bill.warnings.length > 0 && (
        <ul className="space-y-0.5">
          {bill.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1 text-[11.5px] font-medium text-warn">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {w}
            </li>
          ))}
        </ul>
      )}

      {bill.mode !== "later" ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormInput label="Bill number" value={bill.invoiceNo} onChange={(e) => onChange({ ...bill, invoiceNo: e.target.value })} placeholder="As printed on the bill" />
          <FormInput label="Bill date" type="date" value={bill.billDate} onChange={(e) => onChange({ ...bill, billDate: e.target.value })} />
        </div>
      ) : (
        <p className="text-[12px] text-ink-400">The goods are recorded now. The order will show “Bill pending” until the bill is added.</p>
      )}
    </div>
  );
}
