"use client";

import { use, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inr, inrExact, inrRate, qty, shortDate } from "@/lib/format";

interface Line {
  product?: { sku?: string; productId?: string; name?: string; size?: string; unit?: string };
  quantity: number;
  rate: number;
  gstPercent: number;
}
interface ShortLine {
  name: string;
  ordered: number;
  remainingBefore: number;
  invoicedQty: number;
  shortQty: number;
  excessQty: number;
}
interface InvoiceDetail {
  _id: string;
  invoiceNo: string;
  date: string;
  status: string;
  captureMethod: string;
  vendor?: { _id: string; vendorName: string };
  purchaseOrder?: { _id: string; poNumber: string };
  primaryOrder?: { _id: string; orderNo: string; destination?: string; project?: { name: string } };
  warehouse?: { name: string };
  lines: Line[];
  taxable: number;
  gst: number;
  total: number;
  challanNumber?: string;
  receivedBy?: string;
  receivedAt?: string;
  postedAt?: string;
  notes?: string;
  poShortage?: ShortLine[];
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border border-paper-200 bg-paper-50 p-4">
      <div className="text-[11.5px] uppercase tracking-wide text-ink-400">{label}</div>
      <div className="mt-1 text-[14px] font-medium text-ink-900 break-words">{children}</div>
    </div>
  );
}

export default function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [inv, setInv] = useState<InvoiceDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    apiFetch(`/api/invoices/${id}`).then((j) => {
      if (!live) return;
      if (j.success) setInv(j.data);
      else setError(j.error?.message ?? "Could not load this bill");
    });
    return () => {
      live = false;
    };
  }, [id]);

  if (error) return <p className="text-[14px] text-neg">{error}</p>;
  if (!inv) return <p className="text-[14px] text-ink-500">Loading…</p>;

  const po = inv.primaryOrder
    ? { href: `/procurement/${inv.primaryOrder._id}`, no: inv.primaryOrder.orderNo }
    : inv.purchaseOrder
      ? { href: `/procurement/${inv.purchaseOrder._id}`, no: inv.purchaseOrder.poNumber }
      : null;
  const destination = inv.primaryOrder
    ? inv.primaryOrder.destination === "project"
      ? inv.primaryOrder.project?.name ?? "Project"
      : "DIPL Godown"
    : inv.warehouse?.name ?? "DIPL Godown";

  return (
    <div className="space-y-8">
      <Link href="/invoices" className="inline-flex items-center gap-2 text-[13px] font-medium text-ink-500 hover:text-ink-900">
        <ArrowLeft className="h-4 w-4" /> All bills
      </Link>
      <PageHeader
        kicker="Supplier bill"
        title={`Invoice ${inv.invoiceNo}`}
        description={[inv.vendor?.vendorName, shortDate(inv.date)].filter(Boolean).join(" · ")}
        actions={<StatusBadge status={inv.status} />}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Supplier">{inv.vendor?.vendorName ?? "—"}</Fact>
        <Fact label="Purchase order">
          {po ? (
            <Link href={po.href} className="link font-mono">
              {po.no}
            </Link>
          ) : (
            "—"
          )}
        </Fact>
        <Fact label="Went to">{destination}</Fact>
        <Fact label="Challan no.">{inv.challanNumber || "—"}</Fact>
        <Fact label="Received by">{inv.receivedBy || "—"}</Fact>
        <Fact label="Received on">{inv.receivedAt ? shortDate(inv.receivedAt) : "—"}</Fact>
        <Fact label="Captured">{inv.captureMethod === "upload" ? "Read from file" : "Keyed in"}</Fact>
        <Fact label="Posted to stock">{inv.postedAt ? shortDate(inv.postedAt) : "Not yet"}</Fact>
      </div>

      <section>
        <SectionHeader title="Items on this bill" />
        <div className="border border-paper-200 overflow-x-auto">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr>
                <th className="th w-10">#</th>
                <th className="th">Item</th>
                <th className="th">Size</th>
                <th className="th text-right">Qty</th>
                <th className="th text-right">Rate</th>
                <th className="th text-right">GST</th>
                <th className="th text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l, i) => (
                <tr key={i}>
                  <td className="td text-ink-400">{i + 1}</td>
                  <td className="td">
                    <div className="font-medium text-ink-900">{l.product?.name ?? "—"}</div>
                    <div className="font-mono text-[11.5px] text-ink-400">{l.product?.sku ?? l.product?.productId}</div>
                  </td>
                  <td className="td font-medium text-ink-900">{l.product?.size || "—"}</td>
                  <td className="tdn">{qty(l.quantity, l.product?.unit)}</td>
                  <td className="tdn">{inrRate(l.rate)}</td>
                  <td className="tdn text-ink-500">{l.gstPercent}%</td>
                  <td className="tdn font-medium">{inrExact(l.quantity * l.rate)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="td" colSpan={6}>
                  Taxable
                </td>
                <td className="tdn">{inr(inv.taxable)}</td>
              </tr>
              <tr>
                <td className="td" colSpan={6}>
                  GST
                </td>
                <td className="tdn">{inr(inv.gst)}</td>
              </tr>
              <tr>
                <td className="td font-semibold" colSpan={6}>
                  Total
                </td>
                <td className="tdn font-semibold">{inr(inv.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {inv.poShortage && inv.poShortage.length > 0 && (
        <section>
          <SectionHeader title="Against the purchase order" description="What the PO asked for, and what this bill covered." />
          <div className="border border-paper-200 overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Item</th>
                  <th className="th text-right">Ordered</th>
                  <th className="th text-right">Outstanding before</th>
                  <th className="th text-right">On this bill</th>
                  <th className="th text-right">Short</th>
                  <th className="th text-right">Extra</th>
                </tr>
              </thead>
              <tbody>
                {inv.poShortage.map((s, i) => (
                  <tr key={i}>
                    <td className="td font-medium text-ink-900">{s.name}</td>
                    <td className="tdn">{s.ordered}</td>
                    <td className="tdn">{s.remainingBefore}</td>
                    <td className="tdn">{s.invoicedQty}</td>
                    <td className="tdn">{s.shortQty || "—"}</td>
                    <td className="tdn">{s.excessQty || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {inv.notes && <p className="text-[13px] text-ink-600">{inv.notes}</p>}

      <div className="flex flex-wrap gap-2">
        <Link href={`/invoices?invoice=${inv._id}`} className="btn-ghost">
          Open in review →
        </Link>
        {inv.status === "posted" && (
          <Link href="/inventory/stock-movements" className="btn-ghost">
            See it in the stock ledger →
          </Link>
        )}
      </div>
    </div>
  );
}
