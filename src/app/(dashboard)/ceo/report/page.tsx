"use client";

import { useEffect, useState } from "react";
import {
  History,
  ShoppingCart,
  Truck,
  PackageCheck,
  PackagePlus,
  FolderKanban,
  MessageCircle,
  Trash2,
  AlertTriangle,
  ShieldAlert,
  FileText,
  RefreshCcw,
  Download,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { apiFetch } from "@/hooks/use-api";
import { inr, inrShort, qty, timeAgo, shortDate } from "@/lib/format";

interface PoRow {
  id: string;
  orderNo: string;
  vendorName: string;
  totalAmount: number;
  destination: string;
  status: string;
}
interface ReceiptRow {
  id: string;
  orderNo: string;
  vendorName: string;
  challanNumber: string;
  receivedBy: string;
  receivedAt: string | null;
  items: number;
}
interface InvoiceRow {
  id: string;
  invoiceNo: string;
  vendorName: string;
  total: number;
}
interface DeliveredRow {
  id: string;
  projectName: string;
  projectCode: string;
  materialName: string;
  unit: string;
  quantity: number;
  deliveredAt: string | null;
}
interface ShortRow extends DeliveredRow {
  note: string;
}
interface MaterialRow {
  id: string;
  name: string;
  action: "create" | "adjust";
  quantity: number | null;
  by: string;
  date: string;
}
interface ProjectRow {
  id: string;
  projectId: string;
  name: string;
  status: string;
  contractValue: number;
}
interface DeletedRow {
  id: string;
  type: string;
  code: string;
  label: string;
  deletedAt: string;
  deletedBy: string;
}
interface ActivityRow {
  id: string;
  module: string;
  moduleLabel: string;
  action: string;
  actor: string;
  text: string;
  date: string;
}
interface AreaRow {
  module: string;
  moduleLabel: string;
  count: number;
  actions: Record<string, number>;
}

interface ReportData {
  windowStart: string;
  generatedAt: string;
  totalActions: number;
  procurement: {
    posRaised: PoRow[];
    posRaisedCount: number;
    poValueRaised: number;
    receipts: ReceiptRow[];
    receiptsCount: number;
    invoicesCaptured: InvoiceRow[];
    invoicesCount: number;
    invoicesValue: number;
  };
  dispatch: {
    sentCount: number;
    deliveredCount: number;
    delivered: DeliveredRow[];
    shortDeliveries: ShortRow[];
    shortDeliveriesCount: number;
    pendingDeliveries: number;
    outstandingShortfalls: number;
  };
  inventory: {
    newMaterials: number;
    stockAdjustments: number;
    trail: MaterialRow[];
    lowStockCount: number;
  };
  projects: {
    newProjects: ProjectRow[];
    newProjectsCount: number;
  };
  whatsapp: { sent: number; received: number; failed: number };
  deletions: { count: number; items: DeletedRow[] };
  activityByArea: AreaRow[];
  activity: ActivityRow[];
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-5 py-6 text-center text-[13px] text-ink-400">{children}</p>;
}

export default function CeoReportPage() {
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  function fetchReport() {
    return apiFetch("/api/dashboard/ceo-report").then((j) => {
      if (j.success) setData(j.data);
      else setError(j.error?.message ?? "Could not load the report");
    });
  }

  function refresh() {
    setRefreshing(true);
    fetchReport().finally(() => setRefreshing(false));
  }

  function exportReport() {
    const a = document.createElement("a");
    a.href = "/api/dashboard/ceo-report/pdf";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  useEffect(() => {
    fetchReport();
  }, []);

  const summary = data
    ? `In the last 24 hours the portal recorded ${data.totalActions} actions: ${data.procurement.posRaisedCount} purchase order${data.procurement.posRaisedCount === 1 ? "" : "s"} raised worth ${inr(data.procurement.poValueRaised)}, ${data.dispatch.sentCount} dispatch${data.dispatch.sentCount === 1 ? "" : "es"} sent to site, ${data.dispatch.deliveredCount} delivery${data.dispatch.deliveredCount === 1 ? "" : "ies"} confirmed${data.dispatch.shortDeliveriesCount > 0 ? ` (${data.dispatch.shortDeliveriesCount} short)` : ""}, ${data.procurement.invoicesCount} invoice${data.procurement.invoicesCount === 1 ? "" : "s"} captured worth ${inr(data.procurement.invoicesValue)}, ${data.projects.newProjectsCount} new project${data.projects.newProjectsCount === 1 ? "" : "s"}, and ${data.deletions.count} item${data.deletions.count === 1 ? "" : "s"} deleted.`
    : "";

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Automatic · updates live"
        title="CEO Report"
        description={
          data
            ? `Covering ${shortDate(data.windowStart)} ${new Date(data.windowStart).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} → now. Generated ${timeAgo(data.generatedAt)}.`
            : "Everything that happened across the portal in the last 24 hours."
        }
        actions={
          <>
            <Button variant="secondary" onClick={refresh} disabled={refreshing}>
              <RefreshCcw className="h-4 w-4" /> {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
            <Button onClick={exportReport} disabled={!data}>
              <Download className="h-4 w-4" /> Export
            </Button>
          </>
        }
      />

      {error && <p className="text-[13px] text-neg">{error}</p>}

      {!data ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-4 w-3/4 bg-paper-200 animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          <p className="card-pad text-[13.5px] leading-relaxed text-ink-700">{summary}</p>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <KpiCard title="Total actions" value={data.totalActions} icon={History} />
            <KpiCard
              title="POs raised"
              value={data.procurement.posRaisedCount}
              subtitle={inrShort(data.procurement.poValueRaised)}
              icon={ShoppingCart}
            />
            <KpiCard title="Deliveries received" value={data.procurement.receiptsCount} icon={PackagePlus} />
            <KpiCard
              title="Invoices captured"
              value={data.procurement.invoicesCount}
              subtitle={inrShort(data.procurement.invoicesValue)}
              icon={FileText}
            />
            <KpiCard title="Dispatched to site" value={data.dispatch.sentCount} icon={Truck} />
            <KpiCard title="Deliveries confirmed" value={data.dispatch.deliveredCount} icon={PackageCheck} />
            <KpiCard
              title="Short deliveries"
              value={data.dispatch.shortDeliveriesCount}
              tone={data.dispatch.shortDeliveriesCount > 0 ? "warn" : "default"}
              icon={ShieldAlert}
            />
            <KpiCard title="New projects" value={data.projects.newProjectsCount} icon={FolderKanban} />
            <KpiCard title="WhatsApp sent" value={data.whatsapp.sent} subtitle={`${data.whatsapp.received} received · ${data.whatsapp.failed} failed`} icon={MessageCircle} />
            <KpiCard title="Items deleted" value={data.deletions.count} icon={Trash2} />
            <KpiCard title="Low stock (now)" value={data.inventory.lowStockCount} tone={data.inventory.lowStockCount > 0 ? "warn" : "default"} icon={AlertTriangle} />
            <KpiCard
              title="Outstanding shortfalls (now)"
              value={data.dispatch.outstandingShortfalls}
              tone={data.dispatch.outstandingShortfalls > 0 ? "warn" : "default"}
              icon={ShieldAlert}
            />
          </div>

          {/* Procurement */}
          <section className="space-y-4">
            <SectionHeader title="Procurement" description="Purchase orders raised, deliveries received, invoices captured." />
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="card overflow-hidden">
                <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
                  POs raised ({data.procurement.posRaisedCount})
                </div>
                {data.procurement.posRaised.length === 0 ? (
                  <Empty>No purchase orders raised.</Empty>
                ) : (
                  <ul className="divide-y divide-paper-200 max-h-80 overflow-y-auto">
                    {data.procurement.posRaised.map((p) => (
                      <li key={p.id} className="px-4 py-2 text-[12.5px]">
                        <div className="flex justify-between gap-2">
                          <span className="font-medium text-ink-900">{p.orderNo}</span>
                          <span className="tnum">{inr(p.totalAmount)}</span>
                        </div>
                        <div className="text-ink-400">{p.vendorName} · {p.destination}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="card overflow-hidden">
                <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
                  Deliveries received ({data.procurement.receiptsCount})
                </div>
                {data.procurement.receipts.length === 0 ? (
                  <Empty>No deliveries received.</Empty>
                ) : (
                  <ul className="divide-y divide-paper-200 max-h-80 overflow-y-auto">
                    {data.procurement.receipts.map((r) => (
                      <li key={r.id} className="px-4 py-2 text-[12.5px]">
                        <div className="flex justify-between gap-2">
                          <span className="font-medium text-ink-900">{r.orderNo}</span>
                          <span className="text-ink-400">{r.items} item{r.items === 1 ? "" : "s"}</span>
                        </div>
                        <div className="text-ink-400">
                          {r.vendorName} {r.challanNumber ? `· Challan ${r.challanNumber}` : ""}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="card overflow-hidden">
                <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
                  Invoices captured ({data.procurement.invoicesCount})
                </div>
                {data.procurement.invoicesCaptured.length === 0 ? (
                  <Empty>No invoices captured.</Empty>
                ) : (
                  <ul className="divide-y divide-paper-200 max-h-80 overflow-y-auto">
                    {data.procurement.invoicesCaptured.map((i) => (
                      <li key={i.id} className="px-4 py-2 text-[12.5px]">
                        <div className="flex justify-between gap-2">
                          <span className="font-medium text-ink-900">{i.invoiceNo}</span>
                          <span className="tnum">{inr(i.total)}</span>
                        </div>
                        <div className="text-ink-400">{i.vendorName}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>

          {/* Dispatch & site delivery */}
          <section className="space-y-4">
            <SectionHeader
              title="Dispatch & site delivery"
              description={`${data.dispatch.pendingDeliveries} dispatch(es) currently in transit · ${data.dispatch.outstandingShortfalls} shortfall(s) still outstanding.`}
            />
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card overflow-hidden">
                <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
                  Confirmed delivered ({data.dispatch.deliveredCount})
                </div>
                {data.dispatch.delivered.length === 0 ? (
                  <Empty>No deliveries confirmed at site.</Empty>
                ) : (
                  <ul className="divide-y divide-paper-200 max-h-80 overflow-y-auto">
                    {data.dispatch.delivered.map((d) => (
                      <li key={d.id} className="px-4 py-2 text-[12.5px]">
                        <div className="flex justify-between gap-2">
                          <span className="font-medium text-ink-900">{d.materialName}</span>
                          <span className="tnum">{qty(d.quantity, d.unit)}</span>
                        </div>
                        <div className="text-ink-400">{d.projectCode} · {d.projectName}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="card overflow-hidden">
                <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900 flex items-center gap-2">
                  Short deliveries ({data.dispatch.shortDeliveriesCount})
                  {data.dispatch.shortDeliveriesCount > 0 && <ShieldAlert className="h-3.5 w-3.5 text-warn" />}
                </div>
                {data.dispatch.shortDeliveries.length === 0 ? (
                  <Empty>No short deliveries reported.</Empty>
                ) : (
                  <ul className="divide-y divide-paper-200 max-h-80 overflow-y-auto">
                    {data.dispatch.shortDeliveries.map((d) => (
                      <li key={d.id} className="px-4 py-2 text-[12.5px] bg-amber-50/40">
                        <div className="font-medium text-ink-900">{d.materialName} · {d.projectCode}</div>
                        <div className="text-ink-500 mt-0.5">{d.note}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>

          {/* Inventory & Projects */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="card overflow-hidden">
              <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
                Inventory activity ({data.inventory.newMaterials} new · {data.inventory.stockAdjustments} adjusted)
              </div>
              {data.inventory.trail.length === 0 ? (
                <Empty>No inventory changes.</Empty>
              ) : (
                <ul className="divide-y divide-paper-200 max-h-80 overflow-y-auto">
                  {data.inventory.trail.map((m) => (
                    <li key={m.id} className="px-4 py-2 text-[12.5px]">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium text-ink-900">{m.name}</span>
                        <span className="text-ink-400">{m.action === "create" ? "New" : `+${m.quantity}`}</span>
                      </div>
                      <div className="text-ink-400">{m.by} · {timeAgo(m.date)}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card overflow-hidden">
              <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
                New projects ({data.projects.newProjectsCount})
              </div>
              {data.projects.newProjects.length === 0 ? (
                <Empty>No new projects.</Empty>
              ) : (
                <ul className="divide-y divide-paper-200 max-h-80 overflow-y-auto">
                  {data.projects.newProjects.map((p) => (
                    <li key={p.id} className="px-4 py-2 text-[12.5px]">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium text-ink-900">{p.projectId} · {p.name}</span>
                        <span className="tnum">{inrShort(p.contractValue)}</span>
                      </div>
                      <div className="text-ink-400">{p.status}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* Deletions */}
          {data.deletions.count > 0 && (
            <section className="card overflow-hidden">
              <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
                Deleted in the last 24 hours ({data.deletions.count})
              </div>
              <ul className="divide-y divide-paper-200">
                {data.deletions.items.map((d) => (
                  <li key={d.id} className="px-4 py-2 text-[12.5px]">
                    <div className="font-medium text-ink-900">{d.code} · {d.label}</div>
                    <div className="text-ink-400">{d.deletedBy} · {timeAgo(d.deletedAt)}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Activity by area */}
          <section className="space-y-3">
            <SectionHeader title="Activity by area" description="Every change recorded in the audit trail, grouped by module." />
            <div className="flex flex-wrap gap-2">
              {data.activityByArea.map((a) => (
                <span
                  key={a.module}
                  className="inline-flex items-center gap-1.5 border border-paper-300 bg-paper-50 px-2.5 py-1 text-[12px] text-ink-700"
                >
                  <span className="font-medium text-ink-900">{a.moduleLabel}</span>
                  <span className="tnum text-ink-500">{a.count}</span>
                </span>
              ))}
              {data.activityByArea.length === 0 && <p className="text-[13px] text-ink-400">No activity recorded.</p>}
            </div>
          </section>

          {/* Full activity feed */}
          <section className="card overflow-hidden">
            <div className="px-4 py-2.5 border-b border-paper-200 text-[13px] font-semibold text-ink-900">
              Full activity feed
            </div>
            {data.activity.length === 0 ? (
              <Empty>Nothing happened in the last 24 hours.</Empty>
            ) : (
              <ul className="divide-y divide-paper-200 max-h-[32rem] overflow-y-auto">
                {data.activity.map((a) => (
                  <li key={a.id} className="px-4 py-2 text-[12.5px] flex items-start justify-between gap-3">
                    <span className="text-ink-700">{a.text}</span>
                    <span className="shrink-0 text-ink-400 whitespace-nowrap">{timeAgo(a.date)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
