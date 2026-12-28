"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Building2, Download, FolderKanban, Mail, MapPin, Pencil, Phone, Warehouse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { StatusBadge, Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { usePermission, useUserRole } from "@/hooks/use-permission";
import { DeleteButton } from "@/components/recycle/delete-button";
import { PO_LETTERHEAD } from "@/config/brand";
import { inrExact, inrRate, qtyDual, shortDate } from "@/lib/format";
import { withPieces } from "@/lib/pieces";
import { rupeesInWords } from "@/lib/number-words";
import {
  PurchaseOrderPaper,
  PurchaseOrderPrintStyle,
  downloadPurchaseOrderPdf,
  purchaseOrderTotals,
  type PurchaseOrder as PaperOrder,
} from "./purchase-order-paper";

type Order = PaperOrder & {
  invoices?: PoInvoice[];
  receipts?: PoReceipt[];
  billed?: number;
};

interface PoInvoice {
  _id: string;
  invoiceNo: string;
  date?: string;
  challanNumber?: string;
  receivedBy?: string;
  receivedAt?: string;
  taxable?: number;
  gst?: number;
  total?: number;
  status?: string;
}

interface PoReceipt {
  _id: string;
  receivedAt?: string;
  receivedBy?: string;
  challanNumber?: string;
  lines?: { name: string; size?: string; quantity: number; pieces?: number; unit: string; countedUnit?: string; countedUnitSize?: number }[];
}

function Info({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  if (!children) return null;
  return (
    <div className="flex items-start gap-2 text-[13px] text-ink-700">
      <span className="mt-0.5 text-ink-400 shrink-0">{icon}</span>
      <span>{children}</span>
    </div>
  );
}

function TotalRow({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={strong ? "flex justify-between border-t border-paper-300 pt-3 text-[15px] font-semibold text-ink-900" : "flex justify-between text-[13px] text-ink-600"}>
      <span>{label}</span>
      <span className="tnum">{inrExact(value)}</span>
    </div>
  );
}

export function PurchaseOrderDocument({ orderId }: { orderId: string }) {
  const router = useRouter();
  const role = useUserRole();
  const canDeletePO = usePermission("purchase_order.delete") && (role === "ADMIN" || role === "TEAM");
  const canEditPO = usePermission("purchase_order.create");
  const [state, setState] = useState<{ id: string; order?: Order; error?: string } | null>(null);

  useEffect(() => {
    let live = true;
    apiFetch(`/api/primary-orders/${orderId}`)
      .then((j) => {
        if (!live) return;
        setState(j.success ? { id: orderId, order: j.data } : { id: orderId, error: j.error?.message ?? "Could not load the order" });
      })
      .catch(() => {
        if (live) setState({ id: orderId, error: "Network error" });
      });
    return () => {
      live = false;
    };
  }, [orderId]);

  const current = state && state.id === orderId ? state : null;
  const o = current?.order;
  const download = () => o && downloadPurchaseOrderPdf(o);

  const { subtotal, freight, taxable, gstPercent, half, grand } = o
    ? purchaseOrderTotals(o)
    : { subtotal: 0, freight: 0, taxable: 0, gstPercent: 18, half: 0, grand: 0 };
  const billableSubtotal = o
    ? o.lines.filter((l) => l.billingType !== "non-billable").reduce((s, l) => s + l.amount, 0)
    : 0;
  const nonBillableSubtotal = subtotal - billableSubtotal;

  const vendorAddress = o?.vendor ? [o.vendor.address, o.vendor.city, o.vendor.state, o.vendor.pincode].filter(Boolean).join(", ") : "";
  const toInventory = o?.destination !== "project";
  const siteAddress = toInventory
    ? PO_LETTERHEAD.address
    : [o?.site?.address, o?.site?.city, o?.site?.state, o?.site?.pincode].filter(Boolean).join(", ") || o?.project?.location || "";
  const paymentTerms = o?.paymentTerms || o?.vendor?.paymentTerms || "";

  return (
    <div className="space-y-8">
      {/* Only the paper version prints; the on-screen version below is hidden when printing. */}
      <PurchaseOrderPrintStyle />
      <div className="space-y-8 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 hover:text-ink-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>
          <div className="flex items-center gap-2">
            {canEditPO &&
              o &&
              (o.status === "placed" || o.status === "draft") &&
              (o.receipts?.length ?? 0) === 0 && (
                <Link href={`/procurement/new?edit=${orderId}`}>
                  <Button variant="secondary">
                    <Pencil className="h-4 w-4" /> Edit PO
                  </Button>
                </Link>
              )}
            {canDeletePO && o && (
              <DeleteButton endpoint={`/api/primary-orders/${orderId}`} label={`Purchase order ${o.orderNo}`} redirectTo="/procurement" />
            )}
            <Button onClick={download} disabled={!o}>
              <Download className="h-4 w-4" /> Download PDF
            </Button>
          </div>
        </div>

        {!current ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-4 w-3/4 bg-paper-200 animate-pulse" />
            ))}
          </div>
        ) : current.error || !o ? (
          <p className="text-[13px] text-neg">{current.error}</p>
        ) : (
          <>
            <div className="card-pad flex flex-wrap items-center justify-between gap-6">
              <div className="flex items-center gap-5 min-w-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={PO_LETTERHEAD.logo} alt="DIPL" className="h-24 w-auto shrink-0" />
                <div className="min-w-0">
                  <div className="kicker">Purchase order</div>
                  <h1 className="mt-1 font-serif text-[30px] sm:text-[38px] leading-[1.1] tracking-tight text-ink-900">
                    {o.orderNo}
                  </h1>
                  <p className="mt-1 text-[13px] text-ink-500">
                    Placed {shortDate(o.orderDate ?? o.createdAt)}
                    {o.createdBy?.name ? ` by ${o.createdBy.name}` : ""}
                  </p>
                </div>
              </div>
              <StatusBadge status={o.status} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiCard title="Grand total" value={inrExact(grand)} subtitle={`incl. ${gstPercent}% GST`} />
              <KpiCard title="Items" value={o.lines.length} subtitle={`${o.lines.reduce((s, l) => s + l.quantity, 0)} units ordered`} />
              <KpiCard title="Expected delivery" value={shortDate(o.expectedDate)} />
              <KpiCard title="Delivering to" value={toInventory ? "DIPL Godown" : o.project?.projectId ?? "Project"} subtitle={toInventory ? "Warehouse" : o.project?.name} />
            </div>

            {o.lines.some((l) => (l.receivedQty ?? 0) < l.quantity) ? (
              <p className="text-[12.5px] text-warn">
                {o.lines.filter((l) => (l.receivedQty ?? 0) >= l.quantity).length} of {o.lines.length} items fully received ·{" "}
                {o.lines.reduce((s, l) => s + Math.max(0, (l.quantity ?? 0) - (l.receivedQty ?? 0)), 0)} unit(s) still pending
                {o.status === "partial" ? " — partial delivery" : ""}
              </p>
            ) : o.status === "delivered" ? (
              <p className="text-[12.5px] text-pos">All items received.</p>
            ) : null}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
              <div className="lg:col-span-2 space-y-6">
                <section className="card overflow-hidden">
                  <div className="px-5 py-4 border-b border-paper-200">
                    <h2 className="font-serif text-[20px] text-ink-900">Materials ordered</h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[720px]">
                      <thead>
                        <tr>
                          <th className="th w-10">#</th>
                          <th className="th">Material</th>
                          <th className="th">Size</th>
                          <th className="th">Billing</th>
                          <th className="th text-right">Ordered</th>
                          <th className="th text-right">Received</th>
                          <th className="th text-right">Balance</th>
                          <th className="th">Unit</th>
                          <th className="th text-right">Rate</th>
                          <th className="th text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {o.lines.map((l, i) => {
                          const ordered = l.quantity ?? 0;
                          const received = l.receivedQty ?? 0;
                          const balance = Math.max(0, ordered - received);
                          return (
                            <tr key={l.lineId ?? l.material} className={balance > 0 ? "bg-amber-50/40" : undefined}>
                              <td className="td text-ink-400">{i + 1}</td>
                              <td className="td">
                                <div className="font-medium text-ink-900">{l.name}</div>
                                {l.make ? <div className="text-[11.5px] text-ink-400">{l.make}</div> : null}
                                {l.remark ? <div className="text-[11.5px] italic text-ink-500">{l.remark}</div> : null}
                              </td>
                              <td className="td font-medium text-ink-900">{l.size || "—"}</td>
                              <td className="td">
                                {l.billingType === "non-billable" ? (
                                  <Chip tone="green">Non-billable</Chip>
                                ) : (
                                  <Chip tone="slate">Billable</Chip>
                                )}
                              </td>
                              <td className="tdn">{withPieces(qtyDual(ordered, l.unit, l.name, l.countedUnit, l.countedUnitSize), l.pieces)}</td>
                              <td className="tdn text-ink-500">{qtyDual(received, l.unit, l.name, l.countedUnit, l.countedUnitSize)}</td>
                              <td className={"tdn " + (balance > 0 ? "font-semibold text-warn" : "text-pos")}>
                                {qtyDual(balance, l.unit, l.name, l.countedUnit, l.countedUnitSize)}
                              </td>
                              <td className="td text-[12px] text-ink-500">{l.unit}</td>
                              <td className="tdn">{inrRate(l.rate)}</td>
                              <td className="tdn font-medium">{inrExact(l.amount)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="card-pad space-y-2 max-w-md ml-auto w-full">
                  {nonBillableSubtotal > 0 && (
                    <>
                      <TotalRow label="Billable lines" value={billableSubtotal} />
                      <TotalRow label="DIPL cost (non-billable)" value={nonBillableSubtotal} />
                    </>
                  )}
                  <TotalRow label="Subtotal" value={subtotal} />
                  <TotalRow label="Freight" value={freight} />
                  <TotalRow label="Taxable value" value={taxable} />
                  <TotalRow label={`SGST ${gstPercent / 2}%`} value={half} />
                  <TotalRow label={`CGST ${gstPercent / 2}%`} value={half} />
                  <TotalRow label="Grand total" value={grand} strong />
                  <p className="pt-1 text-[12px] text-ink-400">{rupeesInWords(grand)}</p>
                </section>

                {/* ── Invoices: one PO can have several bills across several deliveries ── */}
                <section className="card overflow-hidden print:hidden">
                  <div className="px-5 py-4 border-b border-paper-200 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-serif text-[20px] text-ink-900">Invoices against this PO</h2>
                      <p className="text-[12px] text-ink-400 mt-0.5">
                        {inrExact(o.invoices?.reduce((s, i) => s + (i.total ?? 0), 0) ?? 0)} billed of {inrExact(grand)} PO value
                      </p>
                    </div>
                    <Link href="/invoices" className="link text-[12.5px] whitespace-nowrap">
                      Capture invoice
                    </Link>
                  </div>
                  {!o.invoices || o.invoices.length === 0 ? (
                    <p className="px-5 py-8 text-center text-[13px] text-ink-400">No invoice captured against this order yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px]">
                        <thead>
                          <tr>
                            <th className="th">Invoice no.</th>
                            <th className="th">Invoice date</th>
                            <th className="th">Challan</th>
                            <th className="th">Received by</th>
                            <th className="th">Received on</th>
                            <th className="th text-right">Taxable</th>
                            <th className="th text-right">GST</th>
                            <th className="th text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {o.invoices.map((i) => (
                            <tr key={i._id} className="hover:bg-paper-100/80">
                              <td className="td font-mono text-[12px]">{i.invoiceNo}</td>
                              <td className="td tnum whitespace-nowrap">{i.date ? shortDate(i.date) : "—"}</td>
                              <td className="td text-[12px]">{i.challanNumber || "—"}</td>
                              <td className="td text-[12px]">{i.receivedBy || "—"}</td>
                              <td className="td tnum whitespace-nowrap">{i.receivedAt ? shortDate(i.receivedAt) : "—"}</td>
                              <td className="tdn">{inrExact(i.taxable ?? 0)}</td>
                              <td className="tdn">{inrExact(i.gst ?? 0)}</td>
                              <td className="tdn font-medium">{inrExact(i.total ?? 0)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* ── Delivery receipts: every lot that has actually arrived ── */}
                {(o.receipts?.length ?? 0) > 0 && (
                  <section className="card overflow-hidden print:hidden">
                    <div className="px-5 py-4 border-b border-paper-200">
                      <h2 className="font-serif text-[20px] text-ink-900">Deliveries</h2>
                      <p className="text-[12px] text-ink-400 mt-0.5">What has arrived, and when.</p>
                    </div>
                    <ul className="divide-y divide-paper-200">
                      {o.receipts!.map((r) => (
                        <li key={r._id} className="px-5 py-3 text-[12.5px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-ink-900 font-medium">{r.receivedAt ? shortDate(r.receivedAt) : "—"}</span>
                            <span className="text-ink-400 text-[11.5px]">{r.challanNumber ? `Challan ${r.challanNumber}` : ""}</span>
                          </div>
                          <div className="mt-1 text-ink-600">
                            {(r.lines ?? []).map((l, idx) => (
                              <span key={idx} className="mr-3 inline-block">
                                {withPieces(qtyDual(l.quantity, l.unit, l.name, l.countedUnit, l.countedUnitSize), l.pieces)} {l.name}
                                {l.size ? ` · ${l.size}` : ""}
                              </span>
                            ))}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>

              <div className="space-y-6">
                <section className="card-pad space-y-3">
                  <div className="kicker">Vendor</div>
                  <div className="text-[16px] font-medium text-ink-900">{o.vendor?.vendorName ?? "—"}</div>
                  <Info icon={<Building2 className="h-3.5 w-3.5" />}>{o.vendor?.contactPerson}</Info>
                  <Info icon={<Phone className="h-3.5 w-3.5" />}>{o.vendor?.phone}</Info>
                  <Info icon={<Mail className="h-3.5 w-3.5" />}>{o.vendor?.email}</Info>
                  <Info icon={<MapPin className="h-3.5 w-3.5" />}>{vendorAddress}</Info>
                  {o.vendor?.gst && <div className="text-[12px] text-ink-400">GSTN {o.vendor.gst}</div>}
                </section>

                <section className="card-pad space-y-3">
                  <div className="kicker">Delivery</div>
                  {toInventory ? (
                    <Info icon={<Warehouse className="h-3.5 w-3.5" />}>DIPL Godown</Info>
                  ) : (
                    <>
                      <Info icon={<FolderKanban className="h-3.5 w-3.5" />}>
                        {o.project ? (
                          <Link href={`/projects/${o.project._id}`} className="link">
                            {o.project.projectId} · {o.project.name}
                          </Link>
                        ) : null}
                      </Info>
                      {o.site?.name && <div className="text-[13px] font-medium text-ink-900">{o.site.name}</div>}
                    </>
                  )}
                  <Info icon={<MapPin className="h-3.5 w-3.5" />}>{siteAddress}</Info>
                  <Info icon={<Building2 className="h-3.5 w-3.5" />}>{o.contactPerson || (toInventory ? "" : o.site?.contactPerson)}</Info>
                  <Info icon={<Phone className="h-3.5 w-3.5" />}>{o.contactNumber || (toInventory ? "" : o.site?.contactNumber)}</Info>
                  <div className="text-[12px] text-ink-400">Expected {shortDate(o.expectedDate)}</div>
                </section>

                <section className="card-pad space-y-3">
                  <div className="kicker">Terms</div>
                  <div className="text-[13px] text-ink-700">{paymentTerms || "No payment terms recorded."}</div>
                  {o.notes && <p className="text-[12.5px] text-ink-500 whitespace-pre-line">{o.notes}</p>}
                </section>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ── Paper version: shown only when printing / saving as PDF ── */}
      {o && <PurchaseOrderPaper order={o} />}
    </div>
  );
}
