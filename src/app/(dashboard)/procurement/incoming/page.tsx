"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { CheckCircle2, FileText, Truck } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Chip, Meter } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading-state";
import { ViewPoModal } from "@/components/procurement/view-po-modal";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import { inr, qtyDual, shortDate } from "@/lib/format";

interface OrderLine {
  material: string;
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  rate: number;
  amount: number;
}

interface IncomingOrder {
  _id: string;
  orderNo: string;
  vendor?: { vendorName: string };
  lines: OrderLine[];
  totalAmount: number;
  expectedDate: string;
  createdAt: string;
  status: string;
  destination: "inventory" | "project";
  project?: { _id: string; projectId: string; name: string };
  billingType?: "billable" | "non-billable";
  /** Vendor handed the goods over — set when "Delivered" is clicked here. */
  deliveredAt?: string;
  /** Goods actually reached the site — confirmed on the project page. */
  siteArrivedAt?: string | null;
}

interface VehicleItem {
  sku: string;
  name: string;
  quantity: number;
  unit: string;
  rate: number;
  value: number;
}

interface VehicleRow {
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
  const expected = new Date(order.expectedDate).getTime();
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
  const [orders, setOrders] = useState<IncomingOrder[] | null>(null);
  const [vehicles, setVehicles] = useState<VehicleRow[]>([]);
  const [confirmOrder, setConfirmOrder] = useState<IncomingOrder | null>(null);
  const [delivering, setDelivering] = useState(false);
  const [deliverError, setDeliverError] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);

  function load() {
    apiFetch("/api/primary-orders?status=placed&sort=expectedDate&limit=200").then((j) => {
      if (j.success) setOrders(j.data);
      else setOrders([]);
    });
  }

  useEffect(() => {
    load();
    apiFetch("/api/logistics/vehicles").then((j) => j.success && setVehicles(j.data));
  }, []);

  async function confirmDelivery() {
    if (!confirmOrder) return;
    setDelivering(true);
    setDeliverError("");
    const res = await apiPatch(`/api/primary-orders/${confirmOrder._id}/deliver`, {});
    setDelivering(false);
    if (res.success === false) {
      setDeliverError(res.error?.message ?? "Could not confirm delivery.");
      return;
    }
    setConfirmOrder(null);
    load();
  }

  if (orders === null) return <LoadingState text="Loading orders arriving…" />;

  const overdueCount = orders.filter((o) => deliveryProgress(o).overdue).length;
  const todayCount = orders.filter((o) => deliveryProgress(o).label === "Arriving today").length;
  const billableValue = orders
    .filter((o) => o.billingType !== "non-billable")
    .reduce((s, o) => s + o.totalAmount, 0);
  const nonBillableValue = orders
    .filter((o) => o.billingType === "non-billable")
    .reduce((s, o) => s + o.totalAmount, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Procurement"
        title="Logistics"
        description="Vehicle movements from challans, and every purchase order still on its way — confirm it the moment the vendor delivers."
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiCard title="Orders on the way" value={orders.length} />
        <KpiCard title="Arriving today" value={todayCount} tone={todayCount > 0 ? "warn" : "default"} />
        <KpiCard title="Overdue" value={overdueCount} tone={overdueCount > 0 ? "neg" : "default"} />
        <KpiCard title="Customer value" value={inr(billableValue)} />
        <KpiCard title="DIPL cost" value={inr(nonBillableValue)} />
      </div>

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
                  {vehicles.map((v) => (
                    <tr key={v.challanNo} className="hover:bg-paper-100/60 transition-colors">
                      <td className="td">
                        <div className="font-medium text-ink-900">{v.vehicleNumber || "—"}</div>
                        <div className="font-mono text-[11px] text-ink-400">{v.challanNo}</div>
                      </td>
                      <td className="td text-ink-500">{v.transportMode || "—"}</td>
                      <td className="tdn font-medium">{v.deliveryCost == null ? "—" : inr(v.deliveryCost)}</td>
                      <td className="tdn text-ink-500">{inr(v.materialValue)}</td>
                      <td className="td">
                        <div className="max-w-[280px] space-y-0.5">
                          {v.items.slice(0, 4).map((it, i) => (
                            <div key={`${it.sku}-${i}`} className="text-[11.5px] text-ink-600 truncate">
                              {qtyDual(it.quantity, it.unit, it.name)} · {it.name}
                            </div>
                          ))}
                          {v.items.length > 4 && (
                            <div className="text-[11px] text-ink-400">+{v.items.length - 4} more</div>
                          )}
                          {v.items.length === 0 && <span className="text-ink-400">—</span>}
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
          </div>
        )}
      </section>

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
                        ) : (
                          <Chip tone="slate">Billable</Chip>
                        )}
                      </td>
                      <td className="td text-ink-500">{o.destination === "project" ? o.project?.name ?? "Project" : "Inventory"}</td>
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
                        <div className="text-[11px] text-ink-400 mt-1">Expected {shortDate(o.expectedDate)}</div>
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
                          <Button size="sm" variant="secondary" onClick={() => setConfirmOrder(o)}>
                            <Truck className="h-3.5 w-3.5" /> Delivered
                          </Button>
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

      {/* ── Confirm delivery modal ── */}
      <Modal open={!!confirmOrder} onClose={() => !delivering && setConfirmOrder(null)} title="Confirm delivery" maxWidth="max-w-xl">
        {confirmOrder && (
          <div className="space-y-4">
            <p className="text-[13px] text-ink-500">
              Review order <span className="font-medium text-ink-900">{confirmOrder.orderNo}</span> from{" "}
              <span className="font-medium text-ink-900">{confirmOrder.vendor?.vendorName}</span>{" "}
              {confirmOrder.destination === "project" ? (
                <>
                  before sending it to <span className="font-medium text-ink-900">{confirmOrder.project?.name}</span>. Once
                  approved, it shows up under <span className="font-medium text-ink-900">Material arrived</span> on that
                  project&apos;s page until someone there confirms it reached site.
                </>
              ) : (
                "before adding it to inventory."
              )}
            </p>

            <div className="border border-paper-200 overflow-x-auto">
              <table className="w-full min-w-[420px]">
                <thead>
                  <tr>
                    <th className="th">Material</th>
                    <th className="th w-20 text-right">Qty</th>
                    <th className="th w-24 text-right">Rate / cost</th>
                    <th className="th w-24 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {confirmOrder.lines.map((l) => (
                    <tr key={l.material}>
                      <td className="px-2 py-1.5 text-[13px] text-ink-900">{l.name}</td>
                      <td className="px-2 py-1.5 text-right tnum text-[13px]">{qtyDual(l.quantity, l.unit, l.name)}</td>
                      <td className="px-2 py-1.5 text-right tnum text-[13px]">{inr(l.rate)}</td>
                      <td className="px-2 py-1.5 text-right tnum text-[13px] font-medium">{inr(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex justify-end px-3 py-2 border-t border-paper-200 text-[13px]">
                <span className="font-semibold text-ink-900 tnum">Total {inr(confirmOrder.totalAmount)}</span>
              </div>
            </div>

            {confirmOrder.billingType === "non-billable" && (
              <p className="text-[12px] text-ink-500">
                Non-billable PO — DIPL pays these rates from its own pocket; the customer is not charged.
              </p>
            )}
            <p className="text-[12px] text-ink-400">Expected {shortDate(confirmOrder.expectedDate)}</p>

            {deliverError && <p className="text-[13px] text-neg">{deliverError}</p>}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirmOrder(null)} disabled={delivering}>
                Cancel
              </Button>
              <Button onClick={confirmDelivery} disabled={delivering}>
                <CheckCircle2 className="h-4 w-4" />
                {confirmOrder.destination === "project"
                  ? delivering
                    ? "Sending to project…"
                    : "Approve & send to project"
                  : delivering
                    ? "Adding to inventory…"
                    : "Approve & add to inventory"}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <ViewPoModal orderId={previewId} onClose={() => setPreviewId(null)} />
    </div>
  );
}
