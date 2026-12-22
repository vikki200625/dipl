"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inr, inrRate, inrText, qty, shortDate } from "@/lib/format";

interface Vendor {
  vendorName: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  city?: string;
  gst?: string;
  paymentTerms?: string;
}
interface ProjectRef {
  _id: string;
  projectId: string;
  name: string;
}
interface Purchase {
  orderId: string;
  orderNo: string;
  status: string;
  destination: string;
  project: ProjectRef | null;
  vendor: Vendor | null;
  quantity: number;
  rate: number;
  amount: number;
  expectedDate: string;
  orderedAt: string;
  deliveredAt: string | null;
}
interface VendorCard {
  _id: string;
  vendorName: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  gst?: string;
  paymentTerms?: string;
  listedAsSupplier: boolean;
  orders: number;
  invoices: number;
  totalQty: number;
  lastRate: number | null;
  lastDate: string | null;
  lowestRate: number | null;
}
interface InvoiceRow {
  invoiceId: string;
  invoiceNo: string;
  status: string;
  date: string;
  vendor: { vendorName: string } | null;
  warehouse: string | null;
  quantity: number;
  rate: number;
  gstPercent: number;
  amount: number;
}
interface Detail {
  invoices: InvoiceRow[];
  vendors: VendorCard[];
  material: {
    productId: string;
    name: string;
    category: string;
    subCategory?: string;
    make?: string;
    modelNo?: string;
    unit: string;
    size?: string;
    sheet?: string;
    minStock: number;
    specs?: Record<string, string | number>;
  };
  stock: {
    quantity: number;
    quantityToDispatch: number;
    sentOut: number;
    purchasePrice: number;
    purchasePriceExact?: string;
    totalValue: number;
    totalValueExact?: string;
    availableValue: number;
    availableValueExact?: string;
    addedAt: string;
    updatedAt: string;
    note: string | null;
  };
  lastPurchase: Purchase | null;
  purchases: Purchase[];
  projects: {
    project: ProjectRef;
    dispatched: number;
    inTransit: number;
    consumed: number;
    returned: number;
    lastAt: string;
  }[];
  recentMovements: {
    _id: string;
    type: "dispatch" | "consumed" | "returned";
    quantity: number;
    rate: number;
    deliveryStatus: string;
    date: string;
    note: string | null;
    project: ProjectRef | null;
  }[];
}

const MOVE_LABEL = { dispatch: "Dispatched", consumed: "Consumed", returned: "Returned" } as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-medium uppercase tracking-wider text-ink-400">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, value }: { label: string; value?: ReactNode }) {
  if (value === undefined || value === null || value === "") return null;
  return (
    <div>
      <div className="text-[11.5px] text-ink-400">{label}</div>
      <div className="text-[13px] text-ink-900">{value}</div>
    </div>
  );
}

export default function StockDetailModal({ stockId }: { stockId: string }) {
  const [current, setCurrent] = useState<{ id: string; error?: string | null } | null>(null);
  const [state, setState] = useState<{ id: string; detail: Detail | null } | null>(null);

  const d = state && state.id === stockId ? state.detail : null;
  const lp = d?.lastPurchase ?? null;
  const currentForId = current && current.id === stockId ? current : null;

  useEffect(() => {
    let mounted = true;

    async function load() {
      try {
        const j = await apiFetch(`/api/inventory/stock/${stockId}`);
        if (!mounted) return;
        if (j.success) {
          setCurrent({ id: stockId, error: null });
          setState({ id: stockId, detail: j.data as Detail });
        } else {
          setCurrent({ id: stockId, error: j.error?.message ?? "Unable to load stock details" });
          setState({ id: stockId, detail: null });
        }
      } catch (error) {
        if (!mounted) return;
        setCurrent({
          id: stockId,
          error: error instanceof Error ? error.message : "Unable to load stock details",
        });
        setState({ id: stockId, detail: null });
      }
    }

    void load();

    return () => {
      mounted = false;
    };
  }, [stockId]);

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-7 pb-10">
      {/* Breadcrumb */}
      <Link
        href="/inventory"
        className="inline-flex items-center gap-2 text-sm font-medium text-ink-500 transition-colors hover:text-ink-900"
      >
        <ArrowLeft className="h-4 w-4" />
        Inventory
        <span className="text-ink-300">/</span>
        <span className="text-ink-700">Stock details</span>
      </Link>

      {!currentForId ? (
        <div className="space-y-5 animate-pulse">
          <div className="h-8 w-2/5 rounded-lg bg-paper-200" />
          <div className="h-4 w-1/4 rounded bg-paper-200" />
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-32 rounded-xl border border-paper-200 bg-paper-100" />
            ))}
          </div>
          <div className="h-64 rounded-xl border border-paper-200 bg-paper-100" />
        </div>
      ) : currentForId.error || !d ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-6">
          <p className="text-sm font-semibold text-red-800">
            Unable to load stock details
          </p>
          <p className="mt-1 text-sm text-red-700">
            {currentForId.error ?? "The requested stock item could not be found."}
          </p>
          <button
            type="button"
            onClick={() => setState(null)}
            className="mt-4 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-800 transition hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* Product heading */}
          <section className="flex flex-col justify-between gap-5 border-b border-paper-200 pb-6 sm:flex-row sm:items-start">
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-paper-200 px-2.5 py-1 font-mono text-xs font-semibold text-ink-700">
                  {d.material.productId}
                </span>
                <span className="rounded-md border border-paper-200 px-2.5 py-1 text-xs font-medium text-ink-600">
                  {d.material.category}
                </span>
              </div>

              <div>
                <h1 className="break-words text-2xl font-semibold tracking-tight text-ink-900 sm:text-3xl">
                  {d.material.name}
                </h1>
                {d.material.sheet && (
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-ink-500">
                    {d.material.sheet}
                  </p>
                )}
              </div>
            </div>

            <div className="shrink-0 rounded-lg border border-paper-200 bg-paper-100 px-4 py-3">
              <p className="text-xs font-medium uppercase tracking-wider text-ink-400">
                Last stocked
              </p>
              <p className="mt-1 text-sm font-semibold text-ink-900">
                {shortDate(d.stock.addedAt)}
              </p>
            </div>
          </section>

          {/* Stock overview */}
          <section>
            <div className="mb-4">
              <h2 className="text-base font-semibold text-ink-900">
                Stock overview
              </h2>
              <p className="mt-1 text-sm text-ink-500">
                Current inventory position and valuation
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-xl border border-paper-200 bg-white p-5 transition-shadow hover:shadow-sm">
                <p className="text-sm text-ink-500">Available to dispatch</p>
                <p className="mt-3 break-words text-2xl font-semibold tracking-tight text-ink-900">
                  {qty(d.stock.quantityToDispatch, d.material.unit)}
                </p>
                <p className="mt-2 text-xs text-ink-400">
                  Ready for allocation
                </p>
              </div>

              <div className="rounded-xl border border-paper-200 bg-white p-5 transition-shadow hover:shadow-sm">
                <p className="text-sm text-ink-500">Total received</p>
                <p className="mt-3 break-words text-2xl font-semibold tracking-tight text-ink-900">
                  {qty(d.stock.quantity, d.material.unit)}
                </p>
                <p className="mt-2 text-xs text-ink-400">
                  Total recorded quantity
                </p>
              </div>

              <div className="rounded-xl border border-paper-200 bg-white p-5 transition-shadow hover:shadow-sm">
                <p className="text-sm text-ink-500">Sent out to sites</p>
                <p className="mt-3 break-words text-2xl font-semibold tracking-tight text-ink-900">
                  {qty(d.stock.sentOut, d.material.unit)}
                </p>
                <p className="mt-2 text-xs text-ink-400">
                  Recorded dispatch quantity
                </p>
              </div>

              <div className="rounded-xl border border-paper-200 bg-white p-5 transition-shadow hover:shadow-sm">
                <p className="text-sm text-ink-500">Total stock value</p>
                <p className="mt-3 break-words text-2xl font-semibold tracking-tight text-ink-900">
                  {inrText(d.stock.totalValueExact, d.stock.totalValue)}
                </p>
                <p className="mt-2 text-xs text-ink-400">
                  Current recorded valuation
                </p>
              </div>
            </div>
          </section>

          {/* Product details */}
          <Section title="Product information">
            <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Size" value={d.material.size} />
              <Field label="Make / material" value={d.material.make} />
              <Field label="Model number" value={d.material.modelNo} />
              <Field label="Unit" value={d.material.unit} />
              <Field label="Sub-category" value={d.material.subCategory} />
              <Field
                label="Reorder level"
                value={
                  d.material.minStock > 0
                    ? qty(d.material.minStock, d.material.unit)
                    : "Not set"
                }
              />
              {Object.entries(d.material.specs ?? {}).map(([k, v]) => (
                <Field key={k} label={k} value={String(v)} />
              ))}
            </div>
          </Section>

          {/* Valuation and stock information */}
          <Section title="Stock & valuation">
            <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Latest purchase rate" value={inrText(d.stock.purchasePriceExact, d.stock.purchasePrice)} />
              <Field label="Value in stock" value={inrText(d.stock.totalValueExact, d.stock.totalValue)} />
              <Field label="Available value" value={inrText(d.stock.availableValueExact, d.stock.availableValue)} />
              <Field label="Last stocked" value={shortDate(d.stock.addedAt)} />
              <Field label="Stock note" value={d.stock.note} />
            </div>
          </Section>

          {/* Last supplier */}
          <Section title="Last purchased from">
            {lp?.vendor ? (
              <div className="rounded-lg border border-paper-200 p-5">
                <div className="mb-5 flex flex-col gap-2 border-b border-paper-200 pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wider text-ink-400">
                      Supplier
                    </p>
                    <h3 className="mt-1 text-lg font-semibold text-ink-900">
                      {lp.vendor.vendorName}
                    </h3>
                  </div>
                  <div className="rounded-lg bg-paper-100 px-4 py-2">
                    <p className="text-xs text-ink-500">Last rate paid</p>
                    <p className="mt-1 text-base font-semibold text-ink-900">
                      {inrRate(lp.rate)} / {d.material.unit}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
                  <Field label="Quantity" value={qty(lp.quantity, d.material.unit)} />
                  <Field label="Order number" value={lp.orderNo} />
                  <Field
                    label="Delivery date"
                    value={lp.deliveredAt ? shortDate(lp.deliveredAt) : undefined}
                  />
                  <Field
                    label="Contact"
                    value={[lp.vendor.contactPerson, lp.vendor.phone].filter(Boolean).join(" · ")}
                  />
                  <Field label="City" value={lp.vendor.city} />
                  <Field label="GST number" value={lp.vendor.gst} />
                  <Field label="Payment terms" value={lp.vendor.paymentTerms} />
                </div>
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-paper-200 px-4 py-8 text-center text-sm text-ink-500">
                No delivered order is linked to this item yet. Check the vendor
                list and purchase history for additional records.
              </p>
            )}
          </Section>

          {/* Vendors */}
          <Section title={`Suppliers (${d.vendors.length})`}>
            {d.vendors.length === 0 ? (
              <p className="py-5 text-sm text-ink-500">
                No supplier is currently linked to this material.
              </p>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                {d.vendors.map((v) => (
                  <div
                    key={v._id}
                    className="min-w-0 rounded-xl border border-paper-200 p-5 transition-shadow hover:shadow-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-paper-200 pb-4">
                      <h3 className="break-words text-base font-semibold text-ink-900">
                        {v.vendorName}
                      </h3>
                      <div className="flex flex-wrap gap-2">
                        {v.listedAsSupplier && (
                          <Chip tone="slate">Listed supplier</Chip>
                        )}
                        {v.orders + v.invoices > 0 && (
                          <Chip tone="slate">
                            {v.orders} orders · {v.invoices} invoices
                          </Chip>
                        )}
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
                      <Field
                        label="Last rate"
                        value={v.lastRate !== null ? inrRate(v.lastRate) : undefined}
                      />
                      <Field
                        label="Lowest rate"
                        value={v.lowestRate !== null ? inrRate(v.lowestRate) : undefined}
                      />
                      <Field
                        label="Quantity purchased"
                        value={v.totalQty > 0 ? qty(v.totalQty, d.material.unit) : undefined}
                      />
                      <Field
                        label="Last purchased"
                        value={v.lastDate ? shortDate(v.lastDate) : undefined}
                      />
                      <Field
                        label="Contact"
                        value={[v.contactPerson, v.phone].filter(Boolean).join(" · ")}
                      />
                      <Field label="Email" value={v.email} />
                      <Field
                        label="Location"
                        value={[v.city, v.state].filter(Boolean).join(", ")}
                      />
                      <Field label="GST number" value={v.gst} />
                      <Field label="Payment terms" value={v.paymentTerms} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Section>

          {/* Reusable table styling */}
          {[
            {
              title: `Vendor invoices (${d.invoices.length})`,
              empty: "No vendor invoices are linked to this material.",
              headers: ["Invoice", "Vendor", "Qty", "Rate", "GST", "Amount", "Warehouse", "Status", "Date"],
              rows: d.invoices.map((i) => [
                i.invoiceNo,
                i.vendor?.vendorName ?? "—",
                qty(i.quantity, d.material.unit),
                inrRate(i.rate),
                `${i.gstPercent}%`,
                inr(i.amount),
                i.warehouse ?? "—",
                i.status,
                shortDate(i.date),
              ]),
              keys: d.invoices.map((i) => i.invoiceId),
            },
            {
              title: `Purchase history (${d.purchases.length})`,
              empty: "No purchase orders have been recorded for this material.",
              headers: ["Order", "Vendor", "Qty", "Rate", "Amount", "Status", "Date"],
              rows: d.purchases.map((p) => [
                p.orderNo,
                p.vendor?.vendorName ?? "—",
                qty(p.quantity, d.material.unit),
                inrRate(p.rate),
                inr(p.amount),
                `${p.status}${p.destination === "project" && p.project ? ` → ${p.project.projectId}` : ""}`,
                shortDate(p.deliveredAt ?? p.orderedAt),
              ]),
              keys: d.purchases.map((p) => p.orderId),
            },
            {
              title: `Used in projects (${d.projects.length})`,
              empty: "This material has not been dispatched to any project.",
              headers: ["Project", "Dispatched", "In transit", "Consumed", "Returned", "At site"],
              rows: d.projects.map((p) => [
                `${p.project.projectId} · ${p.project.name}`,
                String(p.dispatched),
                String(p.inTransit),
                String(p.consumed),
                String(p.returned),
                String(Math.max(0, p.dispatched - p.consumed - p.returned)),
              ]),
              keys: d.projects.map((p) => p.project._id),
            },
          ].map((table) => (
            <Section key={table.title} title={table.title}>
              {table.rows.length === 0 ? (
                <p className="py-6 text-center text-sm text-ink-500">
                  {table.empty}
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-paper-200">
                  <table className="w-full min-w-max text-left text-sm">
                    <thead className="bg-paper-100">
                      <tr>
                        {table.headers.map((header) => (
                          <th
                            key={header}
                            className="whitespace-nowrap px-4 py-3 text-xs font-semibold uppercase tracking-wide text-ink-500"
                          >
                            {header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-paper-200">
                      {table.rows.map((row, index) => (
                        <tr
                          key={table.keys[index]}
                          className="transition-colors hover:bg-paper-100/70"
                        >
                          {row.map((value, cellIndex) => (
                            <td
                              key={cellIndex}
                              className={`whitespace-nowrap px-4 py-3 text-ink-700 ${cellIndex === 0
                                ? "font-medium text-ink-900"
                                : ""
                                }`}
                            >
                              {value ?? "—"}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
          ))}

          {/* Recent activity */}
          {d.recentMovements.length > 0 && (
            <Section title="Recent stock movements">
              <div className="divide-y divide-paper-200 rounded-lg border border-paper-200">
                {d.recentMovements.map((m) => (
                  <div
                    key={m._id}
                    className="flex flex-col gap-2 px-4 py-4 transition-colors hover:bg-paper-100/70 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink-900">
                        {MOVE_LABEL[m.type]}
                      </p>
                      <p className="mt-1 text-sm text-ink-500">
                        {qty(m.quantity, d.material.unit)}
                        {m.project ? ` · Project ${m.project.projectId}` : ""}
                        {m.type === "dispatch" && m.deliveryStatus === "in_transit"
                          ? " · In transit"
                          : ""}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-medium text-ink-500">
                      {shortDate(m.date)}
                    </span>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}


