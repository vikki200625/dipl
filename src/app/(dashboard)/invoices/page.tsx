"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { clsx } from "clsx";
import { Plus, Search, Upload } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Modal } from "@/components/ui/modal";
import { FormInput, FormSelect, FormTextarea } from "@/components/ui/form-field";
import { Chip, StatusBadge } from "@/components/ui/status-badge";
import { LineEditor, blankLine, lineTotals, type LineDraft, type SkuOption } from "@/components/procurement/line-editor";
import { useFetch, apiFetch, apiPost, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, inrExact, inrRate, inrShort, qty, shortDate } from "@/lib/format";
import { reconcilePo, statusFromNumbers, type PoLineStatus } from "@/lib/po-reconcile";

interface Invoice {
  _id: string;
  invoiceNo: string;
  date: string;
  vendor?: { _id: string; vendorName: string };
  purchaseOrder?: { _id: string; poNumber: string };
  primaryOrder?: { orderNo: string; destination?: "inventory" | "project"; project?: { _id: string; name: string } };
  warehouse?: { _id: string; name: string };
  lines: { product?: { _id: string; sku: string; name: string; size?: string; unit: string }; quantity: number; rate: number; gstPercent: number; primaryOrderLine?: string; billText?: string }[];
  taxable: number;
  gst: number;
  total: number;
  captureMethod: string;
  status: string;
  postedAt?: string;
  notes?: string;
  challanNumber?: string;
  receivedBy?: string;
  receivedAt?: string;
  /** Set once a real delivery has been recorded against the logistics order — the point past which this can no longer be edited. */
  deliveryReceipt?: string;
  /** PO shortage snapshot from when an uploaded PDF was captured. */
  poShortage?: PoShortageLine[];
}

interface PoShortageLine {
  sku?: string;
  name: string;
  ordered: number;
  remainingBefore: number;
  invoicedQty: number;
  shortQty: number;
  excessQty: number;
  status?: PoLineStatus;
}

interface UploadResult {
  parsed: { invoiceNo?: string; invoiceDate?: string; customerRefNo?: string; sellerName?: string; challanNo?: string; charges?: { name: string; amount: number }[]; warnings?: string[] };
  vendor?: { _id: string; vendorName: string };
  purchaseOrder?: { _id: string; poNumber: string; source: "purchase" | "primary"; destination?: string; projectName?: string };
  poLines: { lineId?: string; productId: string; sku?: string; name: string; quantity: number; receivedQty: number; rate: number }[];
  lines: {
    description: string;
    quantity: number;
    rate: number;
    gstPercent: number;
    uom?: string;
    productId?: string;
    sku?: string;
    matchedName?: string;
    matchKind?: string;
    matchedSize?: string;
    suggestions?: { productId: string; sku: string; name: string; size?: string; unit?: string }[];
  }[];
  notes?: string[];
  shortage: PoShortageLine[];
  shortItemCount: number;
}

interface OpenPoLine {
  lineId?: string;
  product?: { _id: string; sku?: string; name?: string; size?: string; unit?: string } | string;
  quantity: number;
  rate: number;
  receivedQty: number;
  sku?: string;
  name?: string;
  size?: string;
  unit?: string;
}

interface OpenPo {
  _id: string;
  poNumber: string;
  vendor?: { _id: string; vendorName: string } | string;
  status: string;
  lines: OpenPoLine[];
  source?: "purchase" | "primary";
  /** Where a logistics order's goods actually go — decides what "Received into" shows. */
  destination?: "inventory" | "project";
  projectName?: string;
}

interface PrimaryOrderLine {
  lineId?: string;
  material?: { _id: string } | string;
  productId?: string;
  name?: string;
  size?: string;
  unit?: string;
  quantity: number;
  rate: number;
  receivedQty?: number;
}

interface PrimaryOrder {
  _id: string;
  orderNo: string;
  vendor?: { _id: string; vendorName: string } | string;
  status: string;
  invoiceCaptured?: boolean;
  lines?: PrimaryOrderLine[];
  destination?: "inventory" | "project";
  project?: { _id: string; name: string } | string;
}

const refId = (r: { _id: string } | string | undefined) => (typeof r === "string" ? r : r?._id ?? "");

/** Where the goods on this bill actually went: the named project, plain "DIPL Godown" for a
 * logistics order kept in the materials pool, or the warehouse picked on a standalone bill. */
function destinationLabel(inv: Invoice): string {
  if (inv.primaryOrder) return inv.primaryOrder.destination === "project" ? inv.primaryOrder.project?.name ?? "Project" : "DIPL Godown";
  return inv.warehouse?.name ?? "DIPL Godown";
}

/**
 * What this draft sends against each PO line, what is still outstanding after it,
 * and anything the comparison cannot account for (shared rules: lib/po-reconcile).
 * Blank draft rows are ignored, so an empty line is not reported as an error.
 */
function computeShortage(po: OpenPo, draft: LineDraft[], billedByLine: Map<string, number>): { rows: PoShortageLine[]; issues: string[] } {
  const filled = draft.filter((d) => d.product || (Number(d.quantity) || 0) > 0);
  const rec = reconcilePo(
    po.lines.map((l) => {
      const productId = refId(l.product);
      const remainingBefore =
        po.source === "primary"
          ? l.quantity - (billedByLine.get(l.lineId ?? "") ?? 0)
          : l.quantity - (l.receivedQty ?? 0);
      return {
        key: l.lineId ?? productId,
        productId,
        sku: l.sku ?? (typeof l.product === "object" ? l.product?.sku : undefined),
        name: l.name ?? (typeof l.product === "object" ? l.product?.name ?? "" : ""),
        ordered: l.quantity,
        remainingBefore,
      };
    }),
    filled.map((d) => ({ productId: d.product || undefined, quantity: Number(d.quantity) || 0 }))
  );
  const issues: string[] = [];
  if (rec.noItem.length) issues.push(`${rec.noItem.length} bill line(s) have no item picked.`);
  if (rec.unlinked.length) issues.push(`${rec.unlinked.length} bill line(s) are for items not on PO ${po.poNumber}.`);
  if (rec.badQty.length) issues.push(`${rec.badQty.length} bill line(s) have a zero or empty quantity.`);
  for (const r of rec.rows)
    if (r.excessQty > 0) issues.push(`${r.name || r.sku || "An item"} is billed ${qty(r.excessQty)} over the PO balance.`);
  return {
    rows: rec.rows.map((r) => ({
      sku: r.sku,
      name: r.name,
      ordered: r.ordered,
      remainingBefore: r.remainingBefore,
      invoicedQty: r.billedQty,
      shortQty: r.remainingAfter,
      excessQty: r.excessQty,
      status: r.status,
    })),
    issues,
  };
}

const STATUS_LABEL: Record<PoLineStatus, { text: string; cls: string }> = {
  full: { text: "Sent in full", cls: "text-ink-900" },
  partial: { text: "Partially sent", cls: "text-amber-700" },
  not_sent: { text: "Not sent", cls: "text-neg" },
  already_complete: { text: "Already complete", cls: "text-ink-400" },
};


/**
 * PO comparison for this bill. `issues` is passed only for a live check (the
 * form); a stored snapshot has none, so no "verified" line is shown for it.
 */
function ShortagePanel({ shortage, poNumber, issues }: { shortage: PoShortageLine[]; poNumber?: string; issues?: string[] }) {
  const counts: Record<PoLineStatus, number> = { full: 0, partial: 0, not_sent: 0, already_complete: 0 };
  for (const s of shortage) counts[s.status ?? statusFromNumbers(s)]++;
  const flagged = (issues?.length ?? 0) > 0;
  return (
    <div className={clsx("mt-4 border px-4 py-3", flagged ? "border-amber-300 bg-amber-50/60" : "border-paper-200 bg-paper-100")}>
      <div className="text-[13px] font-medium text-ink-900">PO {poNumber ?? ""} after this bill</div>
      <div className="mt-1 flex flex-wrap gap-x-5 text-[12.5px] text-ink-700">
        <span>Sent in full: <b className="tnum text-ink-900">{counts.full}</b></span>
        <span>Partially sent: <b className="tnum text-amber-700">{counts.partial}</b></span>
        <span>Not sent: <b className="tnum text-neg">{counts.not_sent}</b></span>
        {counts.already_complete > 0 && <span>Already complete: <b className="tnum">{counts.already_complete}</b></span>}
      </div>
      {issues && issues.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[12px] text-amber-800">
          {issues.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
      {issues && issues.length === 0 && (
        <div className="mt-1 text-[12px] text-ink-600">Every bill line is matched to a PO item and nothing is over-billed.</div>
      )}
      {flagged && <div className="mt-1 text-[12px] font-medium text-amber-800">Fix the points above before relying on these numbers.</div>}
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-ink-500">
              <th className="py-1 pr-3 font-medium">Item</th>
              <th className="py-1 pr-3 text-right font-medium">Ordered</th>
              <th className="py-1 pr-3 text-right font-medium">Outstanding before</th>
              <th className="py-1 pr-3 text-right font-medium">On this bill</th>
              <th className="py-1 pr-3 text-right font-medium">Outstanding after</th>
              <th className="py-1 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {shortage.map((s, i) => {
              const st = s.status ?? statusFromNumbers(s);
              return (
                <tr key={i} className="border-t border-paper-200/70">
                  <td className="py-1 pr-3">
                    {s.sku && <span className="font-mono text-ink-700">{s.sku}</span>}{" "}
                    <span className="text-ink-600">{s.name}</span>
                  </td>
                  <td className="tnum py-1 pr-3 text-right">{qty(s.ordered)}</td>
                  <td className="tnum py-1 pr-3 text-right">{qty(s.remainingBefore)}</td>
                  <td className="tnum py-1 pr-3 text-right">{qty(s.invoicedQty)}</td>
                  <td className="tnum py-1 pr-3 text-right font-semibold">{qty(s.shortQty)}</td>
                  <td className={clsx("py-1 font-medium", STATUS_LABEL[st].cls)}>
                    {STATUS_LABEL[st].text}
                    {s.excessQty > 0 && <span className="ml-1 text-amber-700">(+{qty(s.excessQty)} over)</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface Material {
  _id: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  purchasePrice?: number;
}

function toSku(m: Material): SkuOption {
  return { _id: m._id, sku: m.productId, name: m.name, size: m.size, unit: m.unit, purchasePrice: m.purchasePrice };
}

/** Merge SKU options without dropping ones injected from a prefilled PO. */
function mergeSkus(base: SkuOption[], extra: SkuOption[]): SkuOption[] {
  const byId = new Map(base.map((p) => [p._id, p]));
  for (const p of extra) if (p._id && !byId.has(p._id)) byId.set(p._id, p);
  return [...byId.values()];
}

/** Map a logistics PrimaryOrder onto the PO shape used by the picker. */
function primaryToPo(orders: PrimaryOrder[]): OpenPo[] {
  return orders.map((o) => ({
    _id: o._id,
    poNumber: o.orderNo,
    vendor: o.vendor,
    status: o.invoiceCaptured ? `${o.status} · invoice` : o.status,
    // Keep the real lines: picking a logistics PO must fill the invoice lines.
    lines: (o.lines ?? []).map((l) => ({
      lineId: l.lineId,
      product: refId(l.material as { _id: string } | string),
      quantity: l.quantity,
      rate: l.rate,
      receivedQty: l.receivedQty ?? 0,
      sku: l.productId,
      name: l.name,
      size: l.size,
      unit: l.unit,
    })),
    source: "primary",
    destination: o.destination,
    projectName: typeof o.project === "object" ? o.project?.name : undefined,
  }));
}

function CaptureModal({
  open,
  onClose,
  onSaved,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** When set, the modal edits this draft bill instead of capturing a new one. */
  editing?: Invoice | null;
}) {
  // Posting needs both, the same as the server asks for.
  const canPost = [usePermission("inventory.receive"), usePermission("goods_receipt.create")].every(Boolean);
  const today = new Date().toISOString().slice(0, 10);
  const blank = {
    invoiceNo: "",
    vendor: "",
    purchaseOrder: "",
    warehouse: "",
    date: today,
    notes: "",
    challanNumber: "",
    receivedBy: "",
    receivedAt: today,
  };
  const [form, setForm] = useState(blank);
  const [lines, setLines] = useState<LineDraft[]>([blankLine()]);
  const [vendors, setVendors] = useState<{ _id: string; vendorName: string }[]>([]);
  const [warehouses, setWarehouses] = useState<{ _id: string; name: string }[]>([]);
  const [products, setProducts] = useState<SkuOption[]>([]);
  const [pos, setPos] = useState<OpenPo[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** Billed-so-far per PO line (logistics POs), so the live check knows each line's outstanding balance. */
  const [poBilled, setPoBilled] = useState<Map<string, number>>(new Map());
  const [uploadNote, setUploadNote] = useState("");
  /** True once the current draft came from an uploaded PDF — picking a PO then must not refill the lines. */
  const uploadedRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Opening fresh (not to edit a specific bill) must not carry over a previous edit's form.
  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open && !editing) {
      setForm(blank);
      setLines([blankLine()]);
      setError("");
      setPoBilled(new Map());
      setUploadNote("");
    }
  }
  // Opening the modal fresh starts a manual capture unless a PDF is uploaded into it.
  useEffect(() => {
    if (open && !editing) uploadedRef.current = false;
  }, [open, editing]);

  useEffect(() => {
    if (!open) return;
    apiFetch("/api/vendors?limit=100&sort=vendorName").then((j) => j.success && setVendors(j.data));
    apiFetch("/api/warehouses?limit=100&sort=name").then((j) => j.success && setWarehouses(j.data));
    apiFetch("/api/materials?limit=500&sort=name").then(
      (j) => j.success && setProducts((prev) => mergeSkus(prev, (j.data as Material[]).map(toSku)))
    );
    Promise.all([
      apiFetch("/api/purchase-orders?status=open&limit=100"),
      apiFetch("/api/purchase-orders?status=partial&limit=100"),
      apiFetch("/api/primary-orders?limit=100"),
    ]).then(([a, b, c]) => {
      const loaded = [
        ...(a.success ? a.data : []),
        ...(b.success ? b.data : []),
        ...(c.success ? primaryToPo(c.data as PrimaryOrder[]) : []),
      ] as OpenPo[];
      // Merge rather than replace: a prefilled order may have been injected
      // already, and this list only holds the first page of orders.
      setPos((prev) => {
        const byId = new Map(loaded.map((p) => [p._id, p]));
        for (const p of prev) if (!byId.has(p._id)) byId.set(p._id, p);
        return [...byId.values()];
      });
    });
  }, [open]);

  /* Editing an existing draft: prefill from the invoice itself, not from the URL/PO flow. */
  const [editingId, setEditingId] = useState<string | null>(null);
  if (open && editing && editing._id !== editingId) {
    setEditingId(editing._id);
    setProducts((prev) =>
      mergeSkus(
        prev,
        editing.lines
          .filter((l) => l.product)
          .map((l) => ({
            _id: l.product!._id,
            sku: l.product!.sku,
            name: l.product!.name,
            size: l.product!.size,
            unit: l.product!.unit,
          }))
      )
    );
    setForm({
      invoiceNo: editing.invoiceNo,
      vendor: editing.vendor?._id ?? "",
      purchaseOrder: editing.purchaseOrder?._id ?? "",
      warehouse: editing.warehouse?._id ?? "",
      date: editing.date.slice(0, 10),
      notes: editing.notes ?? "",
      challanNumber: editing.challanNumber ?? "",
      receivedBy: editing.receivedBy ?? "",
      receivedAt: (editing.receivedAt ?? editing.date).slice(0, 10),
    });
    setLines(
      editing.lines.map((l) => ({
        product: l.product?._id ?? "",
        quantity: String(l.quantity),
        rate: String(l.rate),
        gstPercent: String(l.gstPercent),
        primaryOrderLine: l.primaryOrderLine,
        size: l.product?.size,
        billText: l.billText,
      }))
    );
  }
  if (!open && editingId !== null) setEditingId(null);

  /* Auto-fill when redirected from Logistics: ?prefill=1&vendor=&primaryOrder=&orderNo= */
  useEffect(() => {
    if (!open || editing) return;
    const sp = new URLSearchParams(window.location.search);
    if (sp.get("prefill") !== "1") return;

    const vendorParam = sp.get("vendor") ?? "";
    const primaryOrderId = sp.get("primaryOrder") ?? "";
    const orderNoParam = sp.get("orderNo") ?? "";

    // The URL's `lines` payload is only a fallback (it can be long or truncated).
    // The order itself is the authoritative source, so fetch it by id.
    let fallbackLines: LineDraft[] = [];
    let fallbackSkus: SkuOption[] = [];
    try {
      const raw = JSON.parse(sp.get("lines") ?? "[]") as {
        material: string;
        productId?: string;
        name?: string;
        size?: string;
        unit?: string;
        quantity: number;
        rate: number;
      }[];
      fallbackLines = raw.map((l) => ({
        product: l.material,
        quantity: String(l.quantity ?? ""),
        rate: l.rate ? String(l.rate) : "",
        gstPercent: "18",
        size: l.size,
      }));
      fallbackSkus = raw
        .filter((l) => l.material)
        .map((l) => ({
          _id: l.material,
          sku: l.productId ?? "",
          name: l.name ?? "Material",
          size: l.size,
          unit: l.unit ?? "Nos",
          purchasePrice: l.rate ? Number(l.rate) : undefined,
        }));
    } catch {
      /* ignore malformed prefill */
    }

    let live = true;

    (async () => {
      let order: PrimaryOrder | undefined;
      if (primaryOrderId) {
        const j = await apiFetch(`/api/primary-orders/${primaryOrderId}`);
        if (!live) return;
        if (j.success) order = j.data as PrimaryOrder;
      }

      const orderLines = order?.lines ?? [];
      const lines: LineDraft[] = orderLines.length
        ? orderLines
            // Pre-fill what is still unbilled: PO line balance when known, else ordered.
            .map((l) => ({ ...l, quantity: Math.max(0, l.quantity - ((l as { receivedQty?: number }).receivedQty ?? 0)) }))
            .map((l) => ({
              product: refId(l.material),
              quantity: String(l.quantity ?? ""),
              rate: l.rate ? String(Math.round(Number(l.rate) * 100) / 100) : "",
              gstPercent: "18",
              primaryOrderLine: (l as { lineId?: string }).lineId || undefined,
              size: l.size,
            }))
        : fallbackLines;
      const skus: SkuOption[] = orderLines.length
        ? orderLines
            .filter((l) => refId(l.material))
            .map((l) => ({
              _id: refId(l.material),
              sku: l.productId ?? "",
              name: l.name ?? "Material",
              size: l.size,
              unit: l.unit ?? "Nos",
              purchasePrice: l.rate ? Number(l.rate) : undefined,
            }))
        : fallbackSkus;

      const vendor = refId(order?.vendor) || vendorParam;
      const orderNo = order?.orderNo || orderNoParam;

      // Make the order selectable in "Against purchase order" even when it's not
      // in the first 100 orders the picker loaded, and add its materials to the
      // SKU list even when they fall outside the first 500 catalogue rows.
      if (order) setPos((prev) => [...prev.filter((p) => p._id !== order!._id), ...primaryToPo([order!])]);

      setProducts((prev) => mergeSkus(prev, skus));
      setForm((f) => ({
        ...f,
        vendor,
        purchaseOrder: primaryOrderId,
        // Invoice number is the supplier's own number — never auto-fill it from the PO.
        invoiceNo: "",
        notes: orderNo ? `Invoice for purchase order ${orderNo}` : f.notes,
      }));
      setLines(lines.length ? lines : [blankLine()]);

      // Drop the prefill flag so closing and reopening the form starts clean
      // instead of silently refilling the same order again.
      window.history.replaceState({}, "", window.location.pathname);
    })();

    return () => {
      live = false;
    };
  }, [open, editing]);

  // Match by supplier id, normalising how the vendor reference was stored/populated.
  const vendorPos = pos.filter((p) => refId(p.vendor as { _id: string } | string) === form.vendor);

  /** Read a supplier invoice PDF server-side and prefill the whole form from it. */
  async function handleUpload(file: File) {
    setUploading(true);
    setError("");
    setUploadNote("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      // An order already chosen here is the one this bill is for, whatever PO number the supplier printed.
      if (form.purchaseOrder) fd.append("primaryOrder", form.purchaseOrder);
      const res = await fetch("/api/invoices/upload", { method: "POST", body: fd });
      const json = await res.json().catch(() => null);
      if (!json || json.success === false) {
        // Show at the top (under the upload button) as well as in the error slot —
        // the modal scrolls, so a bottom-only message is easy to miss.
        const message = json?.error?.message ?? `Could not read that PDF (server replied ${res.status}).`;
        setError(message);
        setUploadNote(message);
        return;
      }
      const got = json.data as UploadResult;
      uploadedRef.current = true;

      // Make the matched PO selectable even outside the first page loaded above.
      if (got.purchaseOrder) {
        const poEntry: OpenPo = {
          _id: got.purchaseOrder._id,
          poNumber: got.purchaseOrder.poNumber,
          vendor: got.vendor?._id ?? "",
          status: "open",
          source: got.purchaseOrder.source,
          destination: got.purchaseOrder.destination === "project" ? "project" : got.purchaseOrder.source === "primary" ? "inventory" : undefined,
          projectName: got.purchaseOrder.projectName,
          lines: got.poLines.map((l) => ({
            lineId: l.lineId,
            product: l.productId,
            quantity: l.quantity,
            rate: l.rate,
            receivedQty: l.receivedQty,
            sku: l.sku,
            name: l.name,
            unit: "Nos",
          })),
        };
        setPos((prev) => [...prev.filter((p) => p._id !== poEntry._id), poEntry]);
      }

      // Matched catalogue items may sit outside the loaded SKU page — inject them so the selects render.
      const matchedSkus = got.lines
        .filter((l) => l.productId)
        .map((l) => ({
          _id: l.productId!,
          sku: l.sku ?? "",
          name: l.matchedName ?? l.description,
          size: l.matchedSize,
          unit: l.uom ?? "Nos",
          purchasePrice: l.rate,
        }));
      const suggestedSkus = got.lines.flatMap((l) => l.suggestions ?? []).map((s) => ({ _id: s.productId, sku: s.sku, name: s.name, size: s.size, unit: s.unit ?? "Nos" }));
      if (suggestedSkus.length) setProducts((prev) => mergeSkus(prev, suggestedSkus));
      if (matchedSkus.length) setProducts((prev) => mergeSkus(prev, matchedSkus));

      const lineIdByProduct = new Map(got.poLines.filter((l) => l.lineId).map((l) => [l.productId, l.lineId!]));
      setLines(
        got.lines.length
          ? got.lines.map((l) => ({
              product: l.productId ?? "",
              quantity: String(l.quantity),
              rate: String(l.rate),
              gstPercent: String(l.gstPercent),
              primaryOrderLine: l.productId ? lineIdByProduct.get(l.productId) : undefined,
              billText: l.description,
              matchKind: l.matchKind,
              suggestions: l.suggestions,
            }))
          : [blankLine()]
      );
      setForm((f) => ({
        ...f,
        invoiceNo: got.parsed.invoiceNo ?? f.invoiceNo,
        date: got.parsed.invoiceDate ?? f.date,
        vendor: got.vendor?._id ?? f.vendor,
        purchaseOrder: got.purchaseOrder?._id ?? (got.vendor && got.vendor._id !== f.vendor ? "" : f.purchaseOrder),
        challanNumber: got.parsed.challanNo ?? f.challanNumber,
        notes:
          [
            got.parsed.customerRefNo ? `Customer Ref ${got.parsed.customerRefNo}` : "",
            got.parsed.charges?.length ? `Charges not in the items: ${got.parsed.charges.map((c) => `${c.name} ${inrExact(c.amount)}`).join(", ")}` : "",
          ]
            .filter(Boolean)
            .join(". ") || f.notes,
      }));
      // Billed-so-far per PO line: the server's receivedQty is min(ordered, billed) for logistics POs.
      setPoBilled(new Map(got.poLines.filter((l) => l.lineId).map((l) => [l.lineId!, l.receivedQty])));
      const unmatched = got.lines.filter((l) => !l.productId);
      setUploadNote(
        [
          got.purchaseOrder
            ? `Read ${got.lines.length} item(s) from the PDF against PO ${got.purchaseOrder.poNumber}.`
            : got.parsed.customerRefNo
              ? `Read ${got.lines.length} item(s) from the PDF. The bill prints PO ${got.parsed.customerRefNo}, which is not an order with this supplier. Pick the PO below, or leave it empty if there is none.`
              : `Read ${got.lines.length} item(s) from the PDF.`,
          unmatched.length ? `${unmatched.length} item(s) are not in the inventory — pick the closest one shown in Lines below.` : "",
          ...(got.notes ?? []),
          got.parsed.warnings?.length ? `Please verify: ${got.parsed.warnings.join(" ")}` : "",
        ]
          .filter(Boolean)
          .join("\n")
      );
    } catch {
      setError("Could not read that PDF — check the connection and try again.");
      setUploadNote("Could not read that PDF — check the connection and try again.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function pickPo(id: string) {
    const po = pos.find((p) => p._id === id);
    if (!po) {
      setForm((f) => ({ ...f, purchaseOrder: id }));
      return;
    }

    // Picking a PO also selects its supplier and fills the outstanding lines.
    setForm((f) => ({ ...f, purchaseOrder: id, vendor: refId(po.vendor) || f.vendor }));

    // What's still to bill per PO line: ordered minus invoice lines already captured
    // against it (an order can carry several invoices, one per delivery).
    const billedByLine = new Map<string, number>();
    if (po.source === "primary") {
      const full = await apiFetch(`/api/primary-orders/${id}`);
      if (full.success) {
        const invoices = (full.data as { invoices?: { lines?: { primaryOrderLine?: string; quantity?: number }[] }[] }).invoices ?? [];
        for (const inv of invoices)
          for (const il of inv.lines ?? [])
            if (il.primaryOrderLine)
              billedByLine.set(il.primaryOrderLine, (billedByLine.get(il.primaryOrderLine) ?? 0) + (Number(il.quantity) || 0));
      }
    }
    // Lines read from an uploaded PDF stay as read — picking the PO only
    // (re)calculates what's short against it, it must not refill the lines.
    setPoBilled(billedByLine);
    if (uploadedRef.current) return;
    const remainingToBill = po.lines
      .map((l) => ({ ...l, _remaining: Math.max(0, l.quantity - (billedByLine.get(l.lineId ?? "") ?? 0)) }))
      .filter((l) => l._remaining > 1e-6);
    const outstanding =
      po.source === "primary"
        ? remainingToBill
        : po.lines.filter((l) => l.quantity - l.receivedQty > 0).map((l) => ({ ...l, _remaining: undefined }));
    const qtyFor = (l: OpenPoLine & { _remaining?: number }) => {
      if (l._remaining !== undefined) return l._remaining;
      const remainingToReceive = l.quantity - l.receivedQty;
      return remainingToReceive > 0 ? remainingToReceive : l.quantity;
    };

    // The SKU picker only loads the first page of materials, so add any PO line
    // whose material isn't loaded yet — otherwise the select renders blank.
    if (outstanding.length) {
      setProducts((prev) => {
        const byId = new Map(prev.map((p) => [p._id, p]));
        for (const l of outstanding) {
          const pid = refId(l.product);
          if (!pid || byId.has(pid)) continue;
          const ref = typeof l.product === "object" ? l.product : undefined;
          byId.set(pid, {
            _id: pid,
            sku: l.sku || ref?.sku || "",
            name: l.name || ref?.name || "Material",
            size: l.size || ref?.size,
            unit: l.unit || ref?.unit || "Nos",
            purchasePrice: l.rate,
          });
        }
        return [...byId.values()];
      });
      setLines(
        outstanding.map((l) => ({
          product: refId(l.product),
          quantity: String(qtyFor(l as OpenPoLine & { _remaining?: number })),
          rate: String(Math.round(l.rate * 100) / 100),
          gstPercent: "18",
          primaryOrderLine: l.lineId || undefined,
          size: l.size,
        }))
      );
    }
  }

  async function save(post: boolean) {
    setError("");
    // Never drop goods silently: a line with a quantity but no item would vanish from the saved bill.
    const unpicked = lines.map((l, i) => (!l.product && Number(l.quantity) > 0 ? i + 1 : 0)).filter(Boolean);
    if (unpicked.length)
      return setError(`Line ${unpicked.join(", ")} ${unpicked.length === 1 ? "has" : "have"} no item picked. Pick the item, or remove the line if it should not be saved.`);
    setSaving(true);
    // A zero quantity means "not received/invoiced this time" — the line is
    // dropped from this bill and stays pending on the PO (remaining-to-bill
    // is recomputed from stored invoice lines next time the PO is picked).
    const kept = lines
      .filter((l) => l.product && Number(l.quantity) > 0)
      .map((l) => ({
        product: l.product,
        quantity: Number(l.quantity),
        rate: Number(l.rate),
        gstPercent: Number(l.gstPercent),
        primaryOrderLine: l.primaryOrderLine || undefined,
        billText: l.billText || undefined,
      }));
    if (!kept.length) {
      setSaving(false);
      return setError("Enter a quantity above zero for at least one item — zero-quantity items stay pending on the PO.");
    }
    const body = {
      ...form,
      purchaseOrder: form.purchaseOrder || undefined,
      receivedAt: form.receivedAt || undefined,
      post,
      lines: kept,
      captureMethod: uploadedRef.current ? "upload" : "manual",
      poShortage: uploadedRef.current && poCheck ? poCheck.rows : undefined,
    };
    const res = editing ? await apiPatch(`/api/invoices/${editing._id}`, body) : await apiPost("/api/invoices", body);
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not save the bill.");
    setForm(blank);
    setLines([blankLine()]);
    onSaved();
  }

  const t = lineTotals(lines, true);
  const selectedPo = pos.find((p) => p._id === form.purchaseOrder);
  // Live PO comparison: recalculated from the lines as they stand, so edits never leave it stale.
  const poCheck = selectedPo ? computeShortage(selectedPo, lines, poBilled) : null;
  // A logistics-linked bill (captured against a project-bound PrimaryOrder, not a
  // regular warehouse PO) follows its order — vendor and warehouse aren't edited
  // here, since the order's own destination (inventory or project) decides where
  // the goods go, not a warehouse picked on this form. This must also catch a
  // logistics order picked fresh in "Against purchase order" below, not only one
  // already being edited — otherwise a project-bound bill still demands a warehouse.
  const isLogistics = !!editing?.primaryOrder || selectedPo?.source === "primary";

  return (
    <Modal open={open} onClose={onClose} title={editing ? `Edit bill ${editing.invoiceNo}` : "Capture a supplier bill"} maxWidth="max-w-4xl">
      {isLogistics && (
        <p className="mb-4 text-[12.5px] text-ink-500">
          Captured against logistics order <span className="font-mono text-ink-700">{editing?.primaryOrder?.orderNo}</span> —
          supplier, PO and warehouse follow the order and aren&apos;t edited here.
        </p>
      )}
      {!editing && (
        <div className="mb-4 flex flex-wrap items-center gap-3 border border-dashed border-paper-300 bg-paper-100 px-4 py-3">
          <Button variant="secondary" disabled={uploading} onClick={() => fileRef.current?.click()}>
            <Upload className="h-4 w-4" /> {uploading ? "Reading PDF…" : "Upload supplier invoice (PDF)"}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            aria-label="Upload supplier invoice PDF"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleUpload(f);
            }}
          />
          <span className="text-[12px] text-ink-500">
            Items, rates and GST are read from the bill and matched to the PO and SKU master — check the lines, then confirm.
          </span>
        </div>
      )}
      {uploadNote && <p className="mb-4 whitespace-pre-line text-[12.5px] text-ink-600">{uploadNote}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <FormSelect
          label="Supplier"
          required
          value={form.vendor}
          onChange={(e) => setForm({ ...form, vendor: e.target.value, purchaseOrder: "" })}
          disabled={isLogistics}
        >
          <option value="">Select supplier</option>
          {vendors.map((v) => (
            <option key={v._id} value={v._id}>
              {v.vendorName}
            </option>
          ))}
        </FormSelect>
        <FormInput label="Invoice number" required value={form.invoiceNo} onChange={(e) => setForm({ ...form, invoiceNo: e.target.value })} />
        <FormInput label="Invoice date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <FormInput label="Challan number" value={form.challanNumber} onChange={(e) => setForm({ ...form, challanNumber: e.target.value })} placeholder="Delivery note / challan no." />
        <FormInput label="Who received the order" required value={form.receivedBy} onChange={(e) => setForm({ ...form, receivedBy: e.target.value })} placeholder="Person who received the goods" />
        <FormInput label="What date got it" required type="date" value={form.receivedAt} onChange={(e) => setForm({ ...form, receivedAt: e.target.value })} />
        <FormSelect
          label="Against purchase order"
          value={form.purchaseOrder}
          onChange={(e) => pickPo(e.target.value)}
          disabled={!form.vendor || !!editing?.primaryOrder}
          className="sm:col-span-2"
        >
          <option value="">{form.vendor ? (vendorPos.length ? "No PO / direct purchase" : "No open POs for this supplier") : "Pick a supplier first"}</option>
          {vendorPos.map((p) => (
            <option key={p._id} value={p._id}>
              {p.poNumber} · {p.status}
            </option>
          ))}
        </FormSelect>
        {/* Inventory stock is one godown pool; only an old-style PO keeps stock per warehouse. */}
        {isLogistics || selectedPo?.source !== "purchase" ? (
          <FormInput
            label="Received into"
            // Picking the order already fills this — fall back to the invoice's own
            // order (populated with destination/project) when editing one whose
            // order fell outside the first page of orders loaded above.
            value={
              (selectedPo?.destination ?? editing?.primaryOrder?.destination) === "project"
                ? selectedPo?.projectName ?? editing?.primaryOrder?.project?.name ?? "Project"
                : "DIPL Godown"
            }
            disabled
          />
        ) : (
          <FormSelect label="Received into" required value={form.warehouse} onChange={(e) => setForm({ ...form, warehouse: e.target.value })}>
            <option value="">Select warehouse</option>
            {warehouses.map((w) => (
              <option key={w._id} value={w._id}>
                {w.name}
              </option>
            ))}
          </FormSelect>
        )}
      </div>
      <div className="mt-5">
        <LineEditor lines={lines} onChange={setLines} products={products} withGst />
      </div>
      {poCheck && poCheck.rows.length > 0 && <ShortagePanel shortage={poCheck.rows} poNumber={selectedPo?.poNumber} issues={poCheck.issues} />}
      <FormTextarea label="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="mt-4" />
      <div className="mt-4 border-l-4 border-ink-900 bg-paper-100 px-4 py-3 text-[12.5px] leading-relaxed text-ink-600">
        The rate on the bill becomes the cost of every unit it brings in. Check each line against the printed bill —
        nothing enters stock until you confirm. Stock value to be added: <span className="tnum font-semibold text-ink-900">{inrExact(t.taxable)}</span>.
      </div>
      {error && <p className="mt-3 text-[13px] text-neg">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="secondary" onClick={() => save(false)} disabled={saving}>
          {saving ? "Saving…" : editing ? "Save changes" : "Save as draft"}
        </Button>
        {canPost && !isLogistics && (
          <Button onClick={() => save(true)} disabled={saving}>
            {saving ? "Posting…" : "Confirm & post to stock"}
          </Button>
        )}
      </div>
    </Modal>
  );
}

function ReviewModal({
  invoice,
  onClose,
  onPosted,
  onEdit,
}: {
  invoice: Invoice | null;
  onClose: () => void;
  onPosted: () => void;
  onEdit: (invoice: Invoice) => void;
}) {
  // Posting needs both, the same as the server asks for.
  const canPost = [usePermission("inventory.receive"), usePermission("goods_receipt.create")].every(Boolean);
  const canEdit = usePermission("goods_receipt.create");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function post() {
    if (!invoice) return;
    setBusy(true);
    setError("");
    const res = await apiPost(`/api/invoices/${invoice._id}/post`, {});
    setBusy(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not post");
    onPosted();
  }

  return (
    <Modal open={!!invoice} onClose={onClose} title={invoice ? `Bill ${invoice.invoiceNo}` : "Bill"} maxWidth="max-w-3xl">
      {invoice && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-ink-600">
            <StatusBadge status={invoice.status} />
            <span className="font-medium text-ink-900">{invoice.vendor?.vendorName}</span>
            <span>{shortDate(invoice.date)}</span>
            {(invoice.purchaseOrder || invoice.primaryOrder) && (
              <span className="font-mono text-[12px]">PO {invoice.purchaseOrder?.poNumber ?? invoice.primaryOrder?.orderNo}</span>
            )}
            <span>into {destinationLabel(invoice)}</span>
            <span>Received by <span className="font-medium text-ink-900">{invoice.receivedBy || "—"}</span></span>
          </div>
          <div className="border border-paper-200 overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Matched SKU</th>
                  <th className="th text-right">Qty</th>
                  <th className="th text-right">Rate</th>
                  <th className="th text-right">GST</th>
                  <th className="th text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="td">
                      <div className="font-mono text-[11.5px] text-ink-700">{l.product?.sku}</div>
                      <div className="text-[12px] text-ink-500">
                        {l.product?.name}
                        {l.product?.size && ` · ${l.product.size}`}
                      </div>
                    </td>
                    <td className="tdn">{qty(l.quantity, l.product?.unit)}</td>
                    <td className="tdn">{inrRate(l.rate)}</td>
                    <td className="tdn text-ink-500">{l.gstPercent}%</td>
                    <td className="tdn font-medium">{inrExact(l.quantity * l.rate)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="td" colSpan={4}>
                    Taxable · GST
                  </td>
                  <td className="tdn">
                    {inrExact(invoice.taxable)} · {inrExact(invoice.gst)}
                  </td>
                </tr>
                <tr>
                  <td className="td font-semibold" colSpan={4}>
                    Total
                  </td>
                  <td className="tdn font-semibold">{inrExact(invoice.total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {invoice.poShortage && invoice.poShortage.length > 0 && (
            <ShortagePanel shortage={invoice.poShortage} poNumber={invoice.purchaseOrder?.poNumber ?? invoice.primaryOrder?.orderNo} />
          )}
          {invoice.notes && <p className="text-[13px] text-ink-600">{invoice.notes}</p>}
          {error && <p className="text-[13px] text-neg">{error}</p>}
          <div className="flex flex-wrap justify-between gap-2">
            {invoice.status === "posted" ? (
              <div className="flex flex-wrap gap-2">
                <Link href={`/invoices/${invoice._id}`} className="btn-ghost">
                  See full details →
                </Link>
                <Link href="/inventory/stock-movements" className="btn-ghost">
                  See it in the stock ledger →
                </Link>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/invoices/${invoice._id}`} className="btn-ghost">
                  See full details →
                </Link>
                <span className="text-[12.5px] text-ink-500">Not in stock yet — confirm to post.</span>
              </div>
            )}
            <div className="flex gap-2">
              {canEdit && (invoice.status === "draft" || invoice.primaryOrder) && (
                <Button variant="secondary" onClick={() => onEdit(invoice)}>
                  Edit
                </Button>
              )}
              {(invoice.status === "draft" || invoice.status === "posting_failed") && canPost && (
                <Button onClick={post} disabled={busy}>
                  {busy ? "Posting…" : invoice.status === "posting_failed" ? "Try posting again" : "Confirm & post to stock"}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

export default function InvoiceCapturePage() {
  const canCreate = usePermission("goods_receipt.create");
  const [status, setStatus] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [editing, setEditing] = useState<Invoice | null>(null);
  const [review, setReview] = useState<Invoice | null>(null);
  const [summary, setSummary] = useState<{ purchased: number; purchasedGross: number; postedInvoices: number; draftInvoices: number; vendors: unknown[] } | null>(null);

  const extra = useMemo(() => ({ status }), [status]);
  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } = useFetch<Invoice>("/api/invoices", extra);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput, setSearch, setPage]);

  // Arriving from the stock ledger reference link (?invoice=<id>) → open that bill's review.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const invId = new URLSearchParams(window.location.search).get("invoice");
    if (!invId) return;
    apiFetch(`/api/invoices/${invId}`).then((j) => j.success && setReview(j.data));
  }, []);

  const loadSummary = useCallback(() => {
    apiFetch("/api/procurement/summary").then((j) => j.success && setSummary(j.data));
  }, []);
  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  // Arriving from Logistics with prefilled details → open capture straight away.
  useEffect(() => {
    if (typeof window === "undefined" || !canCreate) return;
    if (new URLSearchParams(window.location.search).get("prefill") === "1") {
      queueMicrotask(() => setCapturing(true));
    }
  }, [canCreate]);

  const reload = () => {
    refetch();
    loadSummary();
  };

  const columns: Column<Invoice>[] = [
    {
      key: "invoiceNo",
      label: "Invoice",
      render: (r) => (
        <button type="button" onClick={() => setReview(r)} className="link font-mono text-[12px] whitespace-nowrap">
          {r.invoiceNo}
        </button>
      ),
    },
    { key: "vendor", label: "Supplier", render: (r) => <span className="font-medium text-ink-900">{r.vendor?.vendorName}</span> },
    { key: "date", label: "Date", render: (r) => <span className="tnum whitespace-nowrap">{shortDate(r.date)}</span> },
    {
      key: "receivedBy",
      label: "Received by",
      render: (r) => (
        <span className="whitespace-nowrap text-[12.5px] text-ink-700">
          {r.receivedBy || "—"}
          {r.receivedAt && <span className="block text-[11px] text-ink-400">{shortDate(r.receivedAt)}</span>}
        </span>
      ),
    },
    { key: "po", label: "PO", render: (r) => <span className="font-mono text-[11.5px] text-ink-500">{r.purchaseOrder?.poNumber ?? r.primaryOrder?.orderNo ?? "—"}</span> },
    {
      key: "warehouse",
      label: "Went to",
      render: (r) =>
        r.primaryOrder?.destination === "project" ? (
          <span className="font-medium text-ink-900">{destinationLabel(r)}</span>
        ) : (
          <span className="text-ink-500">{destinationLabel(r)}</span>
        ),
    },
    {
      key: "captureMethod",
      label: "Captured",
      render: (r) => <Chip tone={r.captureMethod === "upload" ? "violet" : "slate"}>{r.captureMethod === "upload" ? "read from file" : "keyed in"}</Chip>,
    },
    { key: "taxable", label: "Taxable", className: "text-right", render: (r) => <span className="tnum">{inr(r.taxable)}</span> },
    { key: "total", label: "Total", className: "text-right", render: (r) => <span className="tnum font-medium">{inr(r.total)}</span> },
    {
      key: "status",
      label: "Status",
      render: (r) =>
        r.status === "draft" ? (
          <button type="button" onClick={() => setReview(r)} className="chip bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-800">
            review & post
          </button>
        ) : (
          <StatusBadge status={r.status} />
        ),
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Input · human confirmation"
        title="A bill in, priced stock out"
        description="A supplier invoice becomes a SKU-matched warehouse receipt. The printed rate is the cost of that lot from then on — which is why a person confirms every line before it posts."
        actions={
          canCreate && (
            <Button onClick={() => setCapturing(true)}>
              <Plus className="h-4 w-4" /> Capture a bill
            </Button>
          )
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="Bills posted" value={summary?.postedInvoices ?? "—"} subtitle="each wrote warehouse receipts" />
        <KpiCard
          title="Awaiting confirmation"
          value={summary?.draftInvoices ?? "—"}
          tone={summary?.draftInvoices ? "warn" : "default"}
          subtitle="saved, not yet in stock"
        />
        <KpiCard title="Stock value brought in" value={summary ? inrShort(summary.purchased) : "—"} subtitle="taxable value of posted bills" />
        <KpiCard title="Billed incl. GST" value={summary ? inrShort(summary.purchasedGross) : "—"} subtitle="what suppliers will be paid" />
      </div>

      <section>
        <SectionHeader
          title="Recently captured"
          description="How each bill entered the system. Open one to see its lines."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search vendor, invoice no. or challan no.…"
                  className="field !w-72 !pl-9"
                  aria-label="Search invoices by vendor, invoice number or challan number"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {[
                  ["", "All"],
                  ["draft", "Awaiting confirmation"],
                  ["posted", "Posted"],
                ].map(([k, label]) => (
                  <button
                    key={k || "all"}
                    type="button"
                    onClick={() => {
                      setStatus(k);
                      setPage(1);
                    }}
                    className={clsx(
                      "px-2.5 py-1.5 text-[12px] font-medium border transition-colors",
                      status === k ? "bg-ink-900 text-paper-50 border-ink-900" : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          }
        />
        <DataTable columns={columns} data={data} loading={loading}
        error={error} emptyMessage="No bills here." pagination={{ page, pages, total, onPageChange: setPage }} />
      </section>

      <CaptureModal
        open={capturing || !!editing}
        editing={editing}
        onClose={() => {
          setCapturing(false);
          setEditing(null);
        }}
        onSaved={() => {
          setCapturing(false);
          setEditing(null);
          reload();
        }}
      />
      <ReviewModal
        invoice={review}
        onClose={() => setReview(null)}
        onPosted={() => {
          setReview(null);
          reload();
        }}
        onEdit={(inv) => {
          setReview(null);
          setEditing(inv);
        }}
      />
    </div>
  );
}
