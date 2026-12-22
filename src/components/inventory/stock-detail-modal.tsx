"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inrRate, inrText, qty, shortDate } from "@/lib/format";
import { mulTexts, sumTexts } from "@/lib/exact-money";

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
  orderId: string | null;
  orderNo: string | null;
  status: string;
  date: string;
  vendor: { vendorName: string } | null;
  warehouse: string | null;
  quantity: number;
  rate: number;
  gstPercent: number;
  amount: number;
}
/** Exact decimal text as ₹ with Indian digit grouping — every digit kept, nothing rounded. */
function rupeesExact(text: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return `₹${text}`;
  const [, sign, int, frac] = m;
  const grouped = int.length <= 3 ? int : int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + int.slice(-3);
  const f = frac ? frac.replace(/0+$/, "") : "";
  return `${sign}₹${grouped}${f ? "." + f : ""}`;
}

/** Before-GST, GST and after-GST amounts with the working shown, all in exact decimals (display rounds to 2). */
function AmountCalc({ quantity, rate, gstPercent }: { quantity: number; rate: number; gstPercent: number | null }) {
  const before = mulTexts(quantity, rate);
  const gst = gstPercent === null ? null : mulTexts(before, String(gstPercent / 100));
  const after = gst === null ? null : sumTexts([before, gst]);
  return (
    <div className="space-y-0.5 text-[12px] leading-snug text-ink-600">
      <div>
        <span className="text-ink-500">Before GST:</span> {quantity} × {rupeesExact(String(rate))} ={" "}
        <span className="font-medium text-ink-900">{rupeesExact(before)}</span>
      </div>
      {gst !== null && after !== null ? (
        <>
          <div>
            <span className="text-ink-500">GST {gstPercent}%:</span> {rupeesExact(before)} × {gstPercent}% ={" "}
            <span className="font-medium text-ink-900">{rupeesExact(gst)}</span>
          </div>
          <div>
            <span className="text-ink-500">After GST:</span> {rupeesExact(before)} + {rupeesExact(gst)} ={" "}
            <span className="font-semibold text-ink-900">{rupeesExact(after)}</span>
          </div>
        </>
      ) : (
        <div className="text-ink-400">PO value — GST comes with the bill</div>
      )}
    </div>
  );
}

/** Everything billed for this item added up, each step shown. */
function BilledTotals({ invoices, unit }: { invoices: InvoiceRow[]; unit: string }) {
  if (invoices.length === 0) return null;
  const befores = invoices.map((i) => mulTexts(i.quantity, i.rate));
  const gsts = invoices.map((i, k) => mulTexts(befores[k], String((i.gstPercent ?? 0) / 100)));
  const before = sumTexts(befores);
  const gst = sumTexts(gsts);
  const after = sumTexts([before, gst]);
  const items = invoices.reduce((n, i) => n + i.quantity, 0);
  return (
    <div className="mt-3 space-y-1 rounded-lg border border-paper-200 bg-paper-100 px-4 py-3 text-[12.5px] text-ink-700">
      <div className="font-semibold text-ink-900">
        Total billed across {invoices.length} bill{invoices.length === 1 ? "" : "s"}: {qty(items, unit)}
      </div>
      <div>Before GST: {befores.map((b) => rupeesExact(b)).join(" + ")} = <span className="font-medium text-ink-900">{rupeesExact(before)}</span></div>
      <div>GST: {gsts.map((g) => rupeesExact(g)).join(" + ")} = <span className="font-medium text-ink-900">{rupeesExact(gst)}</span></div>
      <div>After GST: {rupeesExact(before)} + {rupeesExact(gst)} = <span className="font-semibold text-ink-900">{rupeesExact(after)}</span></div>
    </div>
  );
}

interface CombinedRow {
  key: string;
  invoice: InvoiceRow | null;
  purchase: Purchase | null;
  orderId: string | null;
  orderNo: string | null;
  vendorName: string | null;
  date: string;
}

// One row per bill with its PO beside it; POs with no bill and bills with no PO keep their own row.
function combineRows(invoices: InvoiceRow[], purchases: Purchase[]): CombinedRow[] {
  const byOrder = new Map(purchases.map((p) => [p.orderId, p]));
  const used = new Set<string>();
  const rows: CombinedRow[] = invoices.map((i) => {
    // A PO split over several bills shows its ordered qty/amount once, on the first bill.
    const found = i.orderId ? byOrder.get(i.orderId) ?? null : null;
    const p = found && !used.has(found.orderId) ? found : null;
    if (found) used.add(found.orderId);
    return {
      key: `i-${i.invoiceId}`,
      invoice: i,
      purchase: p,
      orderId: i.orderId,
      orderNo: found?.orderNo ?? i.orderNo,
      vendorName: i.vendor?.vendorName ?? p?.vendor?.vendorName ?? null,
      date: i.date,
    };
  });
  for (const p of purchases) {
    if (used.has(p.orderId)) continue;
    rows.push({
      key: `p-${p.orderId}`,
      invoice: null,
      purchase: p,
      orderId: p.orderId,
      orderNo: p.orderNo,
      vendorName: p.vendor?.vendorName ?? null,
      date: p.deliveredAt ?? p.orderedAt,
    });
  }
  return rows.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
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
    priceBands: { quantity: number; rate: number; rateExact: string | null; referenceNo: string | null }[];
  }[];
  lots: {
    _id: string;
    receivedAt: string;
    referenceNo: string | null;
    rate: number;
    rateExact: string | null;
    quantity: number;
    remaining: number;
    issuedTo: { project: ProjectRef | null; dispatched: number; returned: number }[];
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
  const combined = d ? combineRows(d.invoices, d.purchases) : [];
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
              title: `Invoices & purchase orders (${combined.length})`,
              empty: "No vendor invoices or purchase orders are linked to this material.",
              headers: ["Invoice", "PO", "Vendor", "Ordered", "Total items billed", "Rate", "Amounts (with working)", "PO status", "Bill status", "Date"],
              rows: combined.map((r) => {
                const src = r.invoice ?? r.purchase!;
                return [
                  r.invoice ? (
                    <Link href={`/invoices/${r.invoice.invoiceId}`} className="font-medium text-brand-700 underline-offset-2 hover:underline">
                      {r.invoice.invoiceNo}
                    </Link>
                  ) : null,
                  r.orderId && r.orderNo ? (
                    <Link href={`/procurement/${r.orderId}`} className="font-medium text-brand-700 underline-offset-2 hover:underline">
                      {r.orderNo}
                    </Link>
                  ) : null,
                  r.vendorName ?? "—",
                  r.purchase ? qty(r.purchase.quantity, d.material.unit) : null,
                  r.invoice ? qty(r.invoice.quantity, d.material.unit) : null,
                  inrRate(src.rate),
                  <AmountCalc key="calc" quantity={src.quantity} rate={src.rate} gstPercent={r.invoice ? r.invoice.gstPercent ?? 0 : null} />,
                  r.purchase
                    ? `${r.purchase.status}${r.purchase.destination === "project" && r.purchase.project ? ` → ${r.purchase.project.projectId}` : ""}`
                    : null,
                  r.invoice ? r.invoice.status : null,
                  shortDate(r.date),
                ];
              }),
              keys: combined.map((r) => r.key),
              footer: <BilledTotals invoices={combined.flatMap((r) => (r.invoice ? [r.invoice] : []))} unit={d.material.unit} />,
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
              {"footer" in table ? table.footer : null}
            </Section>
          ))}

          {/* FIFO price batches */}
          {d.lots.length > 0 && (
            <Section title={`Price batches — oldest is issued first (${d.lots.length})`}>
              <div className="overflow-x-auto rounded-lg border border-paper-200">
                <table className="w-full min-w-max text-left text-sm">
                  <thead className="bg-paper-100">
                    <tr>
                      {["Received", "PO", "Rate", "Received qty", "Taken out", "Left", "Where it went"].map((h) => (
                        <th key={h} className="whitespace-nowrap px-4 py-3 text-xs font-semibold uppercase tracking-wide text-ink-500">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200">
                    {d.lots.map((l) => {
                      const taken = l.quantity - l.remaining;
                      return (
                        <tr key={l._id} className={l.remaining <= 0 ? "text-ink-400" : "text-ink-700"}>
                          <td className="whitespace-nowrap px-4 py-3">{shortDate(l.receivedAt)}</td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-[12px]">{l.referenceNo ?? "—"}</td>
                          <td className="whitespace-nowrap px-4 py-3 font-medium">{rupeesExact(l.rateExact ?? String(l.rate))}</td>
                          <td className="whitespace-nowrap px-4 py-3">{qty(l.quantity, d.material.unit)}</td>
                          <td className="whitespace-nowrap px-4 py-3">{qty(taken, d.material.unit)}</td>
                          <td className="whitespace-nowrap px-4 py-3 font-medium">{l.remaining <= 0 ? "Used up" : qty(l.remaining, d.material.unit)}</td>
                          <td className="px-4 py-3 text-[12.5px]">
                            {l.issuedTo.length === 0
                              ? "—"
                              : l.issuedTo.map((u, i) => (
                                  <div key={i}>
                                    {u.project ? `${u.project.projectId} · ${u.project.name}` : "—"}: {qty(u.dispatched, d.material.unit)}
                                    {u.returned > 0 ? ` (${qty(u.returned, d.material.unit)} returned)` : ""}
                                  </div>
                                ))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Section>
          )}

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
                      {m.priceBands.length > 0 && (
                        <p className="mt-1 text-[12px] text-ink-500">
                          From batches:{" "}
                          {m.priceBands
                            .map((b) => `${qty(b.quantity, d.material.unit)} @ ${rupeesExact(b.rateExact ?? String(b.rate))}${b.referenceNo ? ` (${b.referenceNo})` : ""}`)
                            .join(" + ")}
                        </p>
                      )}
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


