"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { apiFetch } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";

interface VendorInfo {
  vendorName: string;
  contactPerson: string;
  phone: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  gst?: string;
  productsSupplied?: string[] | string;
  paymentTerms?: string;
  notes?: string;
  createdAt: string;
}

interface OrderRow {
  _id: string;
  orderNo: string;
  status: "draft" | "placed" | "partial" | "delivered";
  value: number;
  lineCount: number;
  destination: string;
  project: string | null;
  expectedDate: string;
  deliveredAt: string | null;
}

interface Summary {
  vendor: VendorInfo;
  canSeeOrders: boolean;
  stats: {
    ordersIssued: number;
    delivered: number;
    pending: number;
    overdue: number;
    totalValue: number;
    deliveredValue: number;
    pendingValue: number;
    invoicesPosted: number;
    invoicesDraft: number;
    invoicedValue: number;
  };
  orders: OrderRow[];
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "neg" }) {
  return (
    <div className="border border-paper-200 bg-paper-50 px-3 py-2.5">
      <p className="text-[11px] uppercase tracking-wide text-ink-500">{label}</p>
      <p className={`mt-1 font-serif text-[22px] leading-none tnum ${tone === "neg" ? "text-neg" : "text-ink-900"}`}>{value}</p>
      {sub && <p className="mt-1 text-[12px] text-ink-500 tnum">{sub}</p>}
    </div>
  );
}

function Field({ label, children }: { label: string; children?: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-ink-500">{label}</p>
      <p className="mt-0.5 text-[13.5px] text-ink-900">{children || <span className="text-ink-400">—</span>}</p>
    </div>
  );
}

const STATUS_LABEL = { draft: "Draft", placed: "Pending delivery", partial: "Partly received", delivered: "Delivered" } as const;

export function VendorDetailModal({ vendorId, onClose }: { vendorId: string | null; onClose: () => void }) {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!vendorId) return;
    let cancelled = false;
    setData(null);
    setError("");
    apiFetch(`/api/vendors/${vendorId}/summary`).then((res) => {
      if (cancelled) return;
      if (res.success === false) setError(res.error?.message ?? "Could not load the vendor.");
      else setData(res.data as Summary);
    });
    return () => {
      cancelled = true;
    };
  }, [vendorId]);

  const v = data?.vendor;
  const s = data?.stats;
  const products = Array.isArray(v?.productsSupplied) ? v.productsSupplied.join(", ") : v?.productsSupplied;
  const location = v ? [v.address, v.city, v.state, v.pincode].filter(Boolean).join(", ") : "";

  return (
    <Modal open={!!vendorId} onClose={onClose} title={v?.vendorName ?? "Vendor"} maxWidth="max-w-4xl">
      {error ? (
        <p className="text-[13px] text-neg">{error}</p>
      ) : !data || !v || !s ? (
        <p className="py-10 text-center text-[13px] text-ink-400">Loading…</p>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Contact person">{v.contactPerson}</Field>
            <Field label="Phone">{v.phone}</Field>
            <Field label="Email">{v.email}</Field>
            <Field label="GST number">{v.gst}</Field>
            <Field label="Payment terms">{v.paymentTerms}</Field>
            <Field label="Vendor since">{shortDate(v.createdAt)}</Field>
            <div className="sm:col-span-3">
              <Field label="Address">{location}</Field>
            </div>
            <div className="sm:col-span-3">
              <Field label="Products supplied">{products}</Field>
            </div>
            {v.notes && (
              <div className="sm:col-span-3">
                <Field label="Notes">{v.notes}</Field>
              </div>
            )}
          </div>

          {data.canSeeOrders && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="POs issued" value={String(s.ordersIssued)} sub={inr(s.totalValue)} />
                <Stat label="Delivered" value={String(s.delivered)} sub={inr(s.deliveredValue)} />
                <Stat
                  label="Remaining"
                  value={String(s.pending)}
                  sub={s.overdue > 0 ? `${inr(s.pendingValue)} · ${s.overdue} overdue` : inr(s.pendingValue)}
                  tone={s.overdue > 0 ? "neg" : undefined}
                />
                <Stat
                  label="Invoices posted"
                  value={String(s.invoicesPosted)}
                  sub={`${inr(s.invoicedValue)}${s.invoicesDraft ? ` · ${s.invoicesDraft} draft` : ""}`}
                />
              </div>
              <p className="-mt-3 text-[12px] text-ink-500">
                Values include freight and GST. Payments are not recorded in the app yet, so “delivered” and “remaining”
                reflect order status, not money paid.
              </p>

              <div className="card overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      {["PO", "Status", "Items", "Value", "Destination", "Expected", "Delivered"].map((h) => (
                        <th key={h} className="th">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.orders.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-[13px] text-ink-400">
                          No purchase orders issued to this vendor yet.
                        </td>
                      </tr>
                    ) : (
                      data.orders.map((o) => (
                        <tr key={o._id}>
                          <td className="td font-medium">{o.orderNo}</td>
                          <td className="td">{STATUS_LABEL[o.status]}</td>
                          <td className="td tnum">{o.lineCount}</td>
                          <td className="td tnum">{inr(o.value)}</td>
                          <td className="td">{o.destination === "project" ? o.project || "Project site" : "DIPL Godown"}</td>
                          <td className="td tnum">{shortDate(o.expectedDate)}</td>
                          <td className="td tnum">{o.deliveredAt ? shortDate(o.deliveredAt) : "—"}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
