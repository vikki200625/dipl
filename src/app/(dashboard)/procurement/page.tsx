"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { clsx } from "clsx";
import { ArrowUpRight, Plus } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Meter, StatusBadge, Chip } from "@/components/ui/status-badge";
import { PoStatModal, type PoStatView } from "@/components/procurement/po-stat-modal";
import { ViewPoModal } from "@/components/procurement/view-po-modal";
import { purchaseOrderTotals, type PurchaseOrder } from "@/components/procurement/purchase-order-paper";
import { LowStockAlertBell } from "@/components/inventory/low-stock-alert-bell";
import { IncomingOrdersBell } from "@/components/inventory/incoming-orders-bell";
import { useFetch, apiFetch, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, inrShort, qtyDual, shortDate } from "@/lib/format";

interface PoStats {
  count: number;
  placed: number;   // awaiting (placed + partial)
  partial: number;  // some but not all items received
  delivered: number;
  draft: number;
  value: number;
}

interface Summary {
  openCount: number;
  openValue: number;
  pendingValue: number;
  purchased: number;
  postedInvoices: number;
  draftInvoices: number;
  statusCounts: Record<string, number>;
  vendors: { id: string; name: string; value: number; invoices: number }[];
}

interface ShortageRow {
  _id: string;
  project?: { _id: string; projectId: string; name: string };
  material?: { _id: string; size?: string; countedUnit?: string; countedUnitSize?: number };
  productId: string;
  name: string;
  unit: string;
  requiredQty: number;
  availableQty: number;
  quantity: number;
  billingType?: "billable" | "non-billable";
  createdAt: string;
}

interface InvoiceRow {
  _id: string;
  invoiceNo: string;
  date: string;
  vendor?: { vendorName: string };
  purchaseOrder?: { poNumber: string };
  primaryOrder?: { orderNo: string };
  taxable: number;
  gst: number;
  total: number;
  captureMethod: string;
  status: string;
}

const FILTERS = [
  ["issued", "Issued"],
  ["open", "Awaiting delivery"],
  ["partial", "Partial"],
  ["delivered", "Delivered"],
  ["draft", "Drafts"],
] as const;

export default function ProcurementPage() {
  const canCreate = usePermission("purchase_order.create");
  const canSeeInvoices = usePermission("goods_receipt.view");
  const [status, setStatus] = useState("issued");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [stats, setStats] = useState<PoStats | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [shortages, setShortages] = useState<ShortageRow[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [statView, setStatView] = useState<PoStatView | null>(null);
  const [shortageError, setShortageError] = useState("");

  const extra = useMemo(() => ({ status, sort: "orderDate" }), [status]);
  const { data, loading, error, page, pages, total, setPage } = useFetch<PurchaseOrder>("/api/primary-orders", extra);

  const loadSide = useCallback(() => {
    apiFetch("/api/procurement/summary").then((j) => j.success && setSummary(j.data));
    apiFetch("/api/primary-orders/stats").then((j) => j.success && setStats(j.data));
    apiFetch("/api/material-shortages").then((j) => j.success && setShortages(j.data));
    if (canSeeInvoices) apiFetch("/api/invoices?limit=8").then((j) => j.success && setInvoices(j.data));
  }, [canSeeInvoices]);
  useEffect(() => {
    loadSide();
  }, [loadSide]);

  const vendorTotal = summary?.vendors.reduce((s, v) => s + v.value, 0) ?? 0;
  const counts: Record<string, number | undefined> = {
    issued: stats?.count,
    open: stats?.placed,
    partial: stats?.partial,
    delivered: stats?.delivered,
    draft: stats?.draft,
  };

  const openPreview = (id: string) => setPreviewId(id);

  const columns: Column<PurchaseOrder>[] = [
    {
      key: "orderNo",
      label: "PO number",
      render: (r) => (
        <button type="button" onClick={() => openPreview(r._id)} className="link font-mono text-[12px] whitespace-nowrap">
          {r.orderNo}
        </button>
      ),
    },
    { key: "vendor", label: "Supplier", render: (r) => <span className="font-medium text-ink-900">{r.vendor?.vendorName ?? "—"}</span> },
    {
      key: "destination",
      label: "Delivering to",
      render: (r) =>
        r.project ? (
          <div>
            <div className="text-[12.5px]">{r.project.name}</div>
            <div className="font-mono text-[11px] text-ink-400">{r.project.projectId}</div>
          </div>
        ) : (
          <span className="text-ink-400">DIPL Godown</span>
        ),
    },
    {
      key: "orderDate",
      label: "PO date",
      render: (r) => <span className="tnum whitespace-nowrap">{shortDate(r.orderDate ?? r.createdAt)}</span>,
    },
    {
      key: "expectedDate",
      label: "Expected",
      render: (r) => {
        const late = r.status !== "delivered" && new Date(r.expectedDate) < new Date();
        return <span className={clsx("tnum whitespace-nowrap", late && "text-neg font-medium")}>{shortDate(r.expectedDate)}</span>;
      },
    },
    { key: "lines", label: "Items", className: "text-right", render: (r) => <span className="tnum">{r.lines.length}</span> },
    {
      key: "value",
      label: "Value",
      className: "text-right",
      render: (r) => <span className="tnum font-medium">{inrShort(purchaseOrderTotals(r).grand)}</span>,
    },
    {
      key: "status",
      label: "Status",
      render: (r) => {
        const pendingQty = r.lines.reduce((s, l) => s + Math.max(0, (l.quantity ?? 0) - (l.receivedQty ?? 0)), 0);
        const pendingItems = r.lines.filter((l) => (l.receivedQty ?? 0) < (l.quantity ?? 0)).length;
        return (
          <div className="space-y-1">
            <StatusBadge status={r.status} />
            {pendingQty > 0 && r.status !== "draft" && (
              <div className="text-[11px] text-warn whitespace-nowrap">
                {pendingItems} pending · {pendingQty} unit{pendingQty === 1 ? "" : "s"}
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: "details",
      label: "",
      className: "text-right",
      render: (r) => (
        <Link
          href={`/procurement/${r._id}`}
          className="btn-primary !px-2.5 !py-1 !text-[11.5px] whitespace-nowrap"
        >
          Details
        </Link>
      ),
    },
  ];

  return (
    <div className="space-y-10">
      <PageHeader
        kicker="Supplier · orders and bills"
        title="What was ordered, what arrived"
        description="Purchase orders raised, what suppliers have billed against them, and what is still outstanding."
        actions={
          <div className="flex items-center gap-2">
            <LowStockAlertBell />
            <IncomingOrdersBell />
            {canCreate && (
              <Link href="/procurement/new">
                <Button variant="secondary">
                  <Plus className="h-4 w-4" /> New order
                </Button>
              </Link>
            )}
          </div>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="POs issued" value={stats?.count ?? "—"} subtitle="Excludes deleted and drafts" />
        <KpiCard title="Issued value" value={stats ? inrShort(stats.value) : "—"} subtitle="Incl. freight and GST" onClick={() => setStatView("issued")} />
        <KpiCard title="Awaiting delivery" value={stats?.placed ?? "—"} tone="warn" subtitle="Placed, not yet delivered" onClick={() => setStatView("open")} />
        <KpiCard title="Delivered" value={stats?.delivered ?? "—"} tone="pos" subtitle="Received and closed" onClick={() => setStatView("delivered")} />
      </div>

      <section id="purchase-orders" className="scroll-mt-6">
        <SectionHeader
          title="Purchase orders"
          description={`${total} order${total === 1 ? "" : "s"}${status === "issued" ? " issued" : ` · ${status}`} — deleted orders excluded. Click a PO number for a quick preview, or Details to open the full order and download its PDF.`}
          actions={
            <div className="flex flex-wrap gap-1">
              {FILTERS.map(([k, label]) => (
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
                  {k && <span className="tnum opacity-60"> {counts[k] ?? 0}</span>}
                </button>
              ))}
            </div>
          }
        />
        <DataTable
          columns={columns}
          data={data}
          loading={loading}
          error={error}
          emptyMessage="No purchase orders here."
          pagination={{ page, pages, total, onPageChange: setPage }}
        />
      </section>

      {shortages.length > 0 && (
        <section>
          <SectionHeader
            title="Material shortage"
            description={`${shortages.length} item${shortages.length === 1 ? "" : "s"} project requirements asked for beyond what inventory could dispatch.`}
          />
          {shortageError && <p className="mb-2 text-[13px] text-red-600">{shortageError}</p>}
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Material</th>
                    <th className="th">Project</th>
                    <th className="th text-right">Required</th>
                    <th className="th text-right">From inventory</th>
                    <th className="th text-right">Short</th>
                    <th className="th">Raised</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody>
                  {shortages.map((s) => (
                    <tr key={s._id} className="hover:bg-paper-100/80">
                      <td className="td">
                        <div className="font-medium text-ink-900">
                          {s.name}
                          {s.material?.size && <span className="text-ink-400"> · {s.material.size}</span>}
                          {s.billingType === "non-billable" && <span className="ml-1.5 text-pos">· non-billable</span>}
                        </div>
                        <div className="font-mono text-[11px] text-ink-400">{s.productId}</div>
                      </td>
                      <td className="td">
                        {s.project ? (
                          <Link href={`/projects/${s.project._id}`} className="link text-[12.5px]">
                            {s.project.name}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="tdn">{qtyDual(s.requiredQty, s.unit, s.name, s.material?.countedUnit, s.material?.countedUnitSize)}</td>
                      <td className="tdn">{qtyDual(s.availableQty, s.unit, s.name, s.material?.countedUnit, s.material?.countedUnitSize)}</td>
                      <td className="tdn font-semibold text-warn">{qtyDual(s.quantity, s.unit, s.name, s.material?.countedUnit, s.material?.countedUnitSize)}</td>
                      <td className="td tnum whitespace-nowrap">{shortDate(s.createdAt)}</td>
                      <td className="td text-right whitespace-nowrap">
                        {canCreate && s.project && (
                          <>
                            <Link
                              href={`/procurement/new?destination=project&project=${s.project._id}&restock=${encodeURIComponent(
                                JSON.stringify([
                                  {
                                    material: s.material?._id,
                                    productId: s.productId,
                                    name: s.name,
                                    unit: s.unit,
                                    quantity: s.quantity,
                                    billingType: s.billingType,
                                  },
                                ]),
                              )}`}
                              className="link text-[12.5px]"
                            >
                              Raise PO
                            </Link>
                            <button
                              type="button"
                              className="link ml-3 text-[12.5px]"
                              onClick={async () => {
                                setShortageError("");
                                const res = await apiPatch(`/api/material-shortages/${s._id}`, { status: "ordered" });
                                if (res.success === false) {
                                  setShortageError(res.error?.message ?? "Could not mark this shortage ordered");
                                  return;
                                }
                                loadSide();
                              }}
                            >
                              Mark ordered
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        {canSeeInvoices && (
          <section className="xl:col-span-3">
            <SectionHeader
              title="Supplier invoices"
              description={summary ? `${summary.postedInvoices} posted · ${summary.draftInvoices} awaiting confirmation` : undefined}
              actions={
                <Link href="/invoices" className="link text-[12.5px] inline-flex items-center gap-1">
                  Invoice capture <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              }
            />
            <div className="card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Invoice</th>
                      <th className="th">Supplier</th>
                      <th className="th">PO</th>
                      <th className="th text-right">Taxable</th>
                      <th className="th text-right">Total</th>
                      <th className="th">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-[13px] text-ink-400">
                          No invoices captured yet.
                        </td>
                      </tr>
                    )}
                    {invoices.map((i) => (
                      <tr key={i._id} className="hover:bg-paper-100/80">
                        <td className="td">
                          <div className="font-mono text-[12px]">{i.invoiceNo}</div>
                          <div className="text-[11px] text-ink-400">{shortDate(i.date)}</div>
                        </td>
                        <td className="td">{i.vendor?.vendorName}</td>
                        <td className="td font-mono text-[11.5px] text-ink-500">{i.purchaseOrder?.poNumber ?? i.primaryOrder?.orderNo ?? "—"}</td>
                        <td className="tdn">{inr(i.taxable)}</td>
                        <td className="tdn font-medium">{inr(i.total)}</td>
                        <td className="td">
                          <StatusBadge status={i.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        <section className={canSeeInvoices ? "xl:col-span-2" : "xl:col-span-5"}>
          <SectionHeader title="Supplier-wise purchases" description="Share of posted purchase value by supplier." />
          <div className="card divide-y divide-paper-200">
            {(summary?.vendors.length ?? 0) === 0 && <div className="px-5 py-8 text-[13px] text-ink-400">No posted purchases yet.</div>}
            {summary?.vendors.map((v) => (
              <div key={v.id} className="px-5 py-3.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[13.5px] font-medium text-ink-900 truncate">{v.name}</span>
                  <span className="tnum text-[13.5px] font-semibold text-ink-900">{inrShort(v.value)}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-3">
                  <Meter pct={vendorTotal ? (v.value / vendorTotal) * 100 : 0} />
                  <span className="tnum text-[11px] text-ink-500 w-10 text-right">
                    {vendorTotal ? Math.round((v.value / vendorTotal) * 100) : 0}%
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-ink-400">
                  <Chip tone="slate" className="!px-1.5 !text-[10px]">
                    {v.invoices} invoice{v.invoices === 1 ? "" : "s"}
                  </Chip>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {statView && <PoStatModal view={statView} onClose={() => setStatView(null)} />}
      <ViewPoModal orderId={previewId} onClose={() => setPreviewId(null)} />
    </div>
  );
}
