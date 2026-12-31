"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { ChevronLeft, ChevronRight, FileText, Truck } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { Button } from "@/components/ui/button";
import { Chip, Meter } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading-state";
import { ReceiveDeliveryModal, type ReceiveOrder } from "@/components/procurement/receive-delivery-modal";
import { ViewPoModal } from "@/components/procurement/view-po-modal";
import { OrdersBreakdownModal } from "@/components/procurement/orders-breakdown-modal";
import { VehicleDetailModal } from "@/components/challans/vehicle-detail-modal";
import { apiFetch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, inrPaise, qtyDual, shortDate } from "@/lib/format";

interface OrderLine {
  lineId?: string;
  material: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  quantity: number;
  receivedQty?: number;
  rate: number;
  amount: number;
  billingType?: "billable" | "non-billable";
}

interface IncomingOrder {
  _id: string;
  orderNo: string;
  vendor?: { _id?: string; vendorName: string };
  lines: OrderLine[];
  totalAmount: number;
  expectedDate: string;
  createdAt: string;
  status: string;
  destination: "inventory" | "project";
  project?: { _id: string; projectId: string; name: string };
  billingType?: "billable" | "non-billable";
  /** Supplier invoice captured before delivery. */
  invoiceCaptured?: boolean;
  /** Goods received that no captured bill covers yet. */
  billPending?: boolean;
  /** After a partial delivery: when the pending items are expected. */
  balanceExpectedDate?: string;
  gstPercent?: number;
  /** Vendor handed the goods over — set when "Delivered" is clicked here. */
  deliveredAt?: string;
  /** Goods actually reached the site — confirmed on the project page. */
  siteArrivedAt?: string | null;
}

/** Goods received that no bill covers yet — the reminder list. */
interface PendingBill {
  _id: string;
  orderNo: string;
  vendor: { _id: string; vendorName: string } | null;
  destination: string;
  projectName?: string;
  status: string;
  receivedQty: number;
  billedQty: number;
  billCount: number;
  daysPending: number;
}

interface VehicleItem {
  sku: string;
  name: string;
  size?: string;
  quantity: number;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  rate: number;
  value: number;
}

interface VehicleRow {
  _id: string;
  challanNo: string;
  vehicleNumber?: string;
  transportMode: string;
  ewayBillNo?: string;
  deliveryCost: number | null;
  dispatchDate: string;
  projectId: string;
  projectName: string;
  route: string;
  materialValue: number;
  items: VehicleItem[];
}

/** How close an order is to its expected delivery date. */
function deliveryProgress(order: IncomingOrder) {
  const ordered = new Date(order.createdAt).getTime();
  const expected = new Date(order.balanceExpectedDate ?? order.expectedDate).getTime();
  const now = Date.now();
  const span = expected - ordered;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((now - ordered) / span) * 100)) : 100;
  const daysLeft = Math.ceil((expected - now) / 86_400_000);
  const overdue = now > expected;

  let label: string;
  let tone: "brand" | "warn" | "neg";
  if (overdue) {
    label = `Overdue by ${Math.abs(daysLeft)}d`;
    tone = "neg";
  } else if (daysLeft === 0) {
    label = "Arriving today";
    tone = "warn";
  } else if (daysLeft <= 2) {
    label = `Arriving in ${daysLeft}d`;
    tone = "warn";
  } else {
    label = `Arriving in ${daysLeft}d`;
    tone = "brand";
  }
  return { pct: overdue ? 100 : pct, label, tone, overdue };
}

/**
 * Every order still on its way — the full-page version of the "Incoming orders" bell,
 * also reachable from its "View in detail" link.
 */
export default function IncomingOrdersPage() {
  const canReceive = usePermission("inventory.receive");
  const canAddBill = usePermission("goods_receipt.create");
  const [orders, setOrders] = useState<IncomingOrder[] | null>(null);
  const [vehicles, setVehicles] = useState<VehicleRow[]>([]);
  // Vehicles list pager: 3 vehicle rows per page (not every vehicle in one long table).
  const VEHICLES_PAGE_SIZE = 3;
  const [vehiclePage, setVehiclePage] = useState(0);
  // Per-vehicle items pager: at most 5 items shown in a row, paging through the rest.
  const VEHICLE_ITEMS_PAGE_SIZE = 5;
  const [vehicleItemPages, setVehicleItemPages] = useState<Record<string, number>>({});
  const [selectedVehicle, setSelectedVehicle] = useState<VehicleRow | null>(null);
  const [receiveOrder, setReceiveOrder] = useState<IncomingOrder | null>(null);
  const [billOrder, setBillOrder] = useState<IncomingOrder | null>(null);
  const [pendingBills, setPendingBills] = useState<PendingBill[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [breakdown, setBreakdown] = useState<"all" | "overdue" | "customer" | "dipl" | null>(null);

  function load() {
    apiFetch("/api/primary-orders?status=open&sort=expectedDate&limit=200").then((j) => {
      if (j.success) setOrders(j.data);
      else setOrders([]);
    });
    apiFetch("/api/primary-orders/bill-pending").then((j) => setPendingBills(j.success ? j.data : []));
  }

  /** Open the dialog to add a bill to goods already received (the row only has summary data, so fetch the order). */
  async function openAddBill(id: string) {
    const j = await apiFetch(`/api/primary-orders/${id}`);
    if (j.success) setBillOrder(j.data);
  }

  useEffect(() => {
    load();
    apiFetch("/api/logistics/vehicles").then((j) => j.success && setVehicles(j.data));
  }, []);

  if (orders === null) return <LoadingState text="Loading orders arriving…" />;

  const overdueCount = orders.filter((o) => deliveryProgress(o).overdue).length;
  const todayCount = orders.filter((o) => deliveryProgress(o).label === "Arriving today").length;
  // A PO can mix billable and non-billable lines, so split the value line by line
  // and fall back to the whole-order flag for older orders that have no line tag.
  const splitValue = (o: IncomingOrder) => {
    if (!o.lines?.length) return { billable: o.billingType === "non-billable" ? 0 : o.totalAmount, free: o.billingType === "non-billable" ? o.totalAmount : 0 };
    return o.lines.reduce(
      (acc, l) => {
        if (l.billingType === "non-billable") acc.free += l.amount;
        else acc.billable += l.amount;
        return acc;
      },
      { billable: 0, free: 0 }
    );
  };
  const billableValue = orders.reduce((s, o) => s + splitValue(o).billable, 0);
  const nonBillableValue = orders.reduce((s, o) => s + splitValue(o).free, 0);

  const breakdownViews = {
    all: {
      title: "Orders on the way",
      intro: "Every order not fully delivered yet, at its item value before freight and GST.",
      pick: orders,
      value: (o: IncomingOrder) => o.totalAmount,
    },
    overdue: {
      title: "Overdue",
      intro: "Orders past their expected delivery date, at their item value before freight and GST.",
      pick: orders.filter((o) => deliveryProgress(o).overdue),
      value: (o: IncomingOrder) => o.totalAmount,
    },
    customer: {
      title: "Customer value",
      intro: "The billable items on each order, before freight and GST.",
      pick: orders.filter((o) => splitValue(o).billable > 0),
      value: (o: IncomingOrder) => splitValue(o).billable,
    },
    dipl: {
      title: "DIPL cost",
      intro: "The non-billable items on each order, which DIPL pays for, before freight and GST.",
      pick: orders.filter((o) => splitValue(o).free > 0),
      value: (o: IncomingOrder) => splitValue(o).free,
    },
  };
  const shownBreakdown = breakdown && breakdownViews[breakdown];
  const breakdownNote = (o: IncomingOrder, value: number) => {
    if (breakdown === "customer" || breakdown === "dipl")
      return value < o.totalAmount ? `Part of a ${inrPaise(o.totalAmount)} order` : "The whole order";
    const { label, overdue } = deliveryProgress(o);
    return (
      <>
        <span className={clsx(overdue && "font-medium text-neg")}>{label}</span>
        {` · expected ${shortDate(o.balanceExpectedDate ?? o.expectedDate)}`}
        {o.status === "partial" && " · partially delivered"}
      </>
    );
  };

  // Vehicles table: 3 vehicle rows per page, paged client-side.
  const vehiclePagesCount = Math.max(1, Math.ceil(vehicles.length / VEHICLES_PAGE_SIZE));
  const pagedVehiclePage = Math.min(vehiclePage, vehiclePagesCount - 1);
  const pagedVehicles = vehicles.slice(
    pagedVehiclePage * VEHICLES_PAGE_SIZE,
    pagedVehiclePage * VEHICLES_PAGE_SIZE + VEHICLES_PAGE_SIZE,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Procurement"
        title="Logistics"
        description="Every purchase order still on its way — confirm it the moment the vendor delivers — and vehicle movements from challans."
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiCard title="Orders on the way" value={orders.length} onClick={() => setBreakdown("all")} />
        <KpiCard title="Arriving today" value={todayCount} tone={todayCount > 0 ? "warn" : "default"} />
        <KpiCard title="Overdue" value={overdueCount} tone={overdueCount > 0 ? "neg" : "default"} onClick={() => setBreakdown("overdue")} />
        <KpiCard title="Customer value" value={inr(billableValue)} onClick={() => setBreakdown("customer")} />
        <KpiCard title="DIPL cost" value={inr(nonBillableValue)} onClick={() => setBreakdown("dipl")} />
      </div>

      {selectedVehicle && (
        <VehicleDetailModal
          vehicle={selectedVehicle}
          onClose={() => setSelectedVehicle(null)}
          onUpdated={(u) => {
            setVehicles((prev) => prev.map((x) => (x._id === selectedVehicle._id ? { ...x, ...u } : x)));
            setSelectedVehicle((prev) => (prev ? { ...prev, ...u } : prev));
          }}
        />
      )}

      {orders.length === 0 ? (
        <EmptyState icon={Truck} title="Nothing on order right now" description="Every placed order has already been delivered." />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead>
                <tr>
                  <th className="th">Vendor</th>
                  <th className="th">Order</th>
                  <th className="th">Billing</th>
                  <th className="th">Destination</th>
                  <th className="th w-44">Delivery</th>
                  <th className="th text-right">Value</th>
                  <th className="th" />
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => {
                  const { pct, label, tone } = deliveryProgress(o);
                  return (
                    <tr key={o._id} className="hover:bg-paper-100/60 transition-colors">
                      <td className="td">
                        <div className="text-[13px] font-medium text-ink-900">{o.vendor?.vendorName ?? "Vendor"}</div>
                      </td>
                      <td className="td">
                        <div className="text-[13px] text-ink-900 font-mono">{o.orderNo}</div>
                        <div className="text-[11.5px] text-ink-400">
                          {o.lines.length} item{o.lines.length === 1 ? "" : "s"}
                        </div>
                      </td>
                      <td className="td">
                        {o.billingType === "non-billable" ? (
                          <Chip tone="green">Non-billable · DIPL cost</Chip>
                        ) : o.lines?.some((l) => l.billingType === "non-billable") ? (
                          <Chip tone="amber">Mixed billing</Chip>
                        ) : (
                          <Chip tone="slate">Billable</Chip>
                        )}
                      </td>
                      <td className="td text-ink-500">{o.destination === "project" ? o.project?.name ?? "Project" : "DIPL Godown"}</td>
                      <td className="td">
                        <span
                          className={clsx(
                            "text-[11.5px] font-medium whitespace-nowrap",
                            tone === "neg" && "text-neg",
                            tone === "warn" && "text-warn",
                            tone === "brand" && "text-ink-500"
                          )}
                        >
                          {label}
                        </span>
                        <Meter pct={pct} tone={tone} />
                        {o.status === "partial" ? (
                          <div className="mt-1 space-y-0.5">
                            <div className="text-[11px] font-medium text-warn">Partially delivered</div>
                            {o.balanceExpectedDate ? (
                              <div className="text-[11px] text-ink-500">Pending items expected {shortDate(o.balanceExpectedDate)}</div>
                            ) : (
                              <div className="text-[11px] text-ink-400">Pending items — no new date given</div>
                            )}
                          </div>
                        ) : (
                          <div className="text-[11px] text-ink-400 mt-1">Expected {shortDate(o.expectedDate)}</div>
                        )}
                        {o.billPending && <div className="mt-1"><Chip tone="amber">Bill pending</Chip></div>}
                        {o.deliveredAt && (
                          <div className="text-[11px] text-ink-500">Vendor delivered {shortDate(o.deliveredAt)}</div>
                        )}
                        {o.siteArrivedAt && (
                          <div className="text-[11px] text-pos">Arrived at site {shortDate(o.siteArrivedAt)}</div>
                        )}
                      </td>
                      <td className="tdn font-medium text-ink-900">{inr(o.totalAmount)}</td>
                      <td className="td">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button size="sm" variant="secondary" onClick={() => setPreviewId(o._id)}>
                            <FileText className="h-3.5 w-3.5" /> View PO
                          </Button>
                          {canReceive && (
                            <Button size="sm" variant="secondary" onClick={() => setReceiveOrder(o)}>
                              <Truck className="h-3.5 w-3.5" /> Delivered
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Reminder: received goods with no bill yet ── */}
      {pendingBills.length > 0 && (
        <div className="space-y-2">
          <SectionHeader title="Delivered — bill pending" />
          <div className="border border-paper-200 overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr>
                  <th className="th">Supplier</th>
                  <th className="th">Order</th>
                  <th className="th">Destination</th>
                  <th className="th text-right">Received</th>
                  <th className="th">Waiting</th>
                  <th className="th" />
                </tr>
              </thead>
              <tbody>
                {pendingBills.map((b) => (
                  <tr key={b._id} className="hover:bg-paper-100/60 transition-colors">
                    <td className="td text-[13px] font-medium text-ink-900">{b.vendor?.vendorName ?? "Vendor"}</td>
                    <td className="td font-mono text-[13px] text-ink-900">
                      {b.orderNo}
                      {b.status === "partial" && <span className="ml-1.5 text-[11px] font-sans text-warn">partly delivered</span>}
                    </td>
                    <td className="td text-ink-500">{b.destination === "project" ? b.projectName ?? "Project" : "DIPL Godown"}</td>
                    <td className="tdn">{b.receivedQty}</td>
                    <td className="td">
                      <span className={clsx("text-[12px] font-medium", b.daysPending >= 7 ? "text-neg" : b.daysPending >= 3 ? "text-warn" : "text-ink-500")}>
                        {b.daysPending === 0 ? "Today" : `${b.daysPending} day${b.daysPending === 1 ? "" : "s"}`}
                      </span>
                      {b.billCount > 0 && <span className="ml-1.5 text-[11px] text-ink-400">partly billed</span>}
                    </td>
                    <td className="td">
                      <div className="flex justify-end">
                        {canAddBill && (
                          <Button size="sm" variant="secondary" onClick={() => void openAddBill(b._id)}>
                            <FileText className="h-3.5 w-3.5" /> Add bill
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <section>
        <SectionHeader
          title="Vehicles"
          description="Transport details recorded on challans — vehicle, cost, goods, day and route."
        />
        {vehicles.length === 0 ? (
          <div className="card-pad text-[13px] text-ink-400">No vehicle movements recorded yet.</div>
        ) : (
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px]">
                <thead>
                  <tr>
                    <th className="th">Vehicle</th>
                    <th className="th">Mode</th>
                    <th className="th text-right">Delivery cost</th>
                    <th className="th text-right">Material value</th>
                    <th className="th">Items</th>
                    <th className="th">Date</th>
                    <th className="th">From → To</th>
                    <th className="th">E-way bill</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedVehicles.map((v) => (
                    <tr
                      key={v.challanNo}
                      className="hover:bg-paper-100/60 transition-colors cursor-pointer"
                      title="Click to view details"
                      onClick={() => setSelectedVehicle(v)}
                    >
                      <td className="td">
                        <div className="font-medium text-ink-900">{v.vehicleNumber || "—"}</div>
                        <div className="font-mono text-[11px] text-ink-400">{v.challanNo}</div>
                      </td>
                      <td className="td text-ink-500">{v.transportMode || "—"}</td>
                      <td className="tdn font-medium">{v.deliveryCost == null ? "—" : inr(v.deliveryCost)}</td>
                      <td className="tdn text-ink-500">{inr(v.materialValue)}</td>
                      <td className="td">
                        <div className="max-w-[280px] space-y-0.5">
                          {(() => {
                            const pages = Math.max(1, Math.ceil(v.items.length / VEHICLE_ITEMS_PAGE_SIZE));
                            const page = Math.min(vehicleItemPages[v.challanNo] ?? 0, pages - 1);
                            const start = page * VEHICLE_ITEMS_PAGE_SIZE;
                            return (
                              <>
                                {v.items.slice(start, start + VEHICLE_ITEMS_PAGE_SIZE).map((it, i) => (
                                  <div key={`${it.sku}-${start + i}`} className="text-[11.5px] text-ink-600 truncate">
                                    {qtyDual(it.quantity, it.unit, it.name, it.countedUnit, it.countedUnitSize)} · {it.name}{it.size ? ` · ${it.size}` : ""}
                                  </div>
                                ))}
                                {pages > 1 && (
                                  <div className="flex items-center gap-1 pt-0.5 text-[11px] text-ink-500">
                                    <button
                                      type="button"
                                      disabled={page === 0}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setVehicleItemPages((m) => ({ ...m, [v.challanNo]: Math.max(0, page - 1) }));
                                      }}
                                      className="rounded border border-paper-300 px-1 py-0.5 leading-none disabled:opacity-40"
                                      aria-label="Previous items"
                                    >
                                      <ChevronLeft className="h-3 w-3" />
                                    </button>
                                    <span className="tnum">
                                      {page + 1}/{pages} · {v.items.length} items
                                    </span>
                                    <button
                                      type="button"
                                      disabled={page >= pages - 1}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setVehicleItemPages((m) => ({ ...m, [v.challanNo]: Math.min(pages - 1, page + 1) }));
                                      }}
                                      className="rounded border border-paper-300 px-1 py-0.5 leading-none disabled:opacity-40"
                                      aria-label="Next items"
                                    >
                                      <ChevronRight className="h-3 w-3" />
                                    </button>
                                  </div>
                                )}
                                {v.items.length === 0 && <span className="text-ink-400">—</span>}
                              </>
                            );
                          })()}
                        </div>
                      </td>
                      <td className="td whitespace-nowrap text-[12px] text-ink-500">{shortDate(v.dispatchDate)}</td>
                      <td className="td text-[12px] text-ink-600">{v.route}</td>
                      <td className="td font-mono text-[11px] text-ink-400">{v.ewayBillNo || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {vehiclePagesCount > 1 && (
              <div className="flex items-center justify-between gap-2 border-t border-paper-200 px-3 py-2 text-[12px] text-ink-500">
                <button
                  type="button"
                  disabled={pagedVehiclePage === 0}
                  onClick={() => setVehiclePage(Math.max(0, pagedVehiclePage - 1))}
                  className="rounded border border-paper-300 px-2 py-1 leading-none disabled:opacity-40"
                  aria-label="Previous vehicles"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="tnum">
                  Page {pagedVehiclePage + 1} of {vehiclePagesCount} · {vehicles.length} vehicles
                </span>
                <button
                  type="button"
                  disabled={pagedVehiclePage >= vehiclePagesCount - 1}
                  onClick={() => setVehiclePage(Math.min(vehiclePagesCount - 1, pagedVehiclePage + 1))}
                  className="rounded border border-paper-300 px-2 py-1 leading-none disabled:opacity-40"
                  aria-label="Next vehicles"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* ── Confirm delivery modal ── */}
      <ReceiveDeliveryModal
        order={receiveOrder as ReceiveOrder | null}
        open={!!receiveOrder}
        onClose={() => setReceiveOrder(null)}
        onDone={load}
      />

      <ReceiveDeliveryModal
        order={billOrder as ReceiveOrder | null}
        open={!!billOrder}
        mode="bill-only"
        onClose={() => setBillOrder(null)}
        onDone={load}
      />

      {shownBreakdown && (
        <OrdersBreakdownModal
          title={shownBreakdown.title}
          intro={shownBreakdown.intro}
          rows={shownBreakdown.pick.map((o) => {
            const value = shownBreakdown.value(o);
            return {
              id: o._id,
              orderNo: o.orderNo,
              vendor: o.vendor?.vendorName ?? "Vendor",
              destination: o.destination === "project" ? o.project?.name ?? "Project" : "DIPL Godown",
              value,
              note: breakdownNote(o, value),
            };
          })}
          onClose={() => setBreakdown(null)}
        />
      )}

      <ViewPoModal orderId={previewId} onClose={() => setPreviewId(null)} />
    </div>
  );
}
