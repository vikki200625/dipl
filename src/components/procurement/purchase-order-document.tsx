"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Building2, Download, FolderKanban, Mail, MapPin, Phone, Warehouse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { usePermission, useUserRole } from "@/hooks/use-permission";
import { DeleteButton } from "@/components/recycle/delete-button";
import { PO_LETTERHEAD } from "@/config/brand";
import { inr, qtyDual, shortDate } from "@/lib/format";
import { rupeesInWords } from "@/lib/number-words";
import {
  PurchaseOrderPaper,
  PurchaseOrderPrintStyle,
  downloadPurchaseOrderPdf,
  purchaseOrderTotals,
  type PurchaseOrder as Order,
} from "./purchase-order-paper";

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
      <span className="tnum">{inr(value)}</span>
    </div>
  );
}

export function PurchaseOrderDocument({ orderId }: { orderId: string }) {
  const router = useRouter();
  const role = useUserRole();
  const canDeletePO = usePermission("purchase_order.delete") && (role === "ADMIN" || role === "TEAM");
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
  const download = () => o && downloadPurchaseOrderPdf(o.orderNo);

  const { subtotal, freight, taxable, gstPercent, half, grand } = o
    ? purchaseOrderTotals(o)
    : { subtotal: 0, freight: 0, taxable: 0, gstPercent: 18, half: 0, grand: 0 };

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
                    Placed {shortDate(o.createdAt)}
                    {o.createdBy?.name ? ` by ${o.createdBy.name}` : ""}
                  </p>
                </div>
              </div>
              <StatusBadge status={o.status} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiCard title="Grand total" value={inr(grand)} subtitle={`incl. ${gstPercent}% GST`} />
              <KpiCard title="Items" value={o.lines.length} subtitle={`${o.lines.reduce((s, l) => s + l.quantity, 0)} units in total`} />
              <KpiCard title="Expected delivery" value={shortDate(o.expectedDate)} />
              <KpiCard title="Delivering to" value={toInventory ? "Inventory" : o.project?.projectId ?? "Project"} subtitle={toInventory ? "Warehouse" : o.project?.name} />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
              <div className="lg:col-span-2 space-y-6">
                <section className="card overflow-hidden">
                  <div className="px-5 py-4 border-b border-paper-200">
                    <h2 className="font-serif text-[20px] text-ink-900">Materials ordered</h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px]">
                      <thead>
                        <tr>
                          <th className="th w-10">#</th>
                          <th className="th">Material</th>
                          <th className="th text-right">Qty</th>
                          <th className="th text-right">Rate</th>
                          <th className="th text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {o.lines.map((l, i) => (
                          <tr key={l.material}>
                            <td className="td text-ink-400">{i + 1}</td>
                            <td className="td">
                              <div className="font-medium text-ink-900">{l.name}</div>
                              <div className="font-mono text-[11.5px] text-ink-400">{l.productId}</div>
                            </td>
                            <td className="tdn">{qtyDual(l.quantity, l.unit, l.name)}</td>
                            <td className="tdn">{inr(l.rate)}</td>
                            <td className="tdn font-medium">{inr(l.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="card-pad space-y-2 max-w-md ml-auto w-full">
                  <TotalRow label="Subtotal" value={subtotal} />
                  <TotalRow label="Freight" value={freight} />
                  <TotalRow label="Taxable value" value={taxable} />
                  <TotalRow label={`SGST ${gstPercent / 2}%`} value={half} />
                  <TotalRow label={`CGST ${gstPercent / 2}%`} value={half} />
                  <TotalRow label="Grand total" value={grand} strong />
                  <p className="pt-1 text-[12px] text-ink-400">{rupeesInWords(grand)}</p>
                </section>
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
                    <Info icon={<Warehouse className="h-3.5 w-3.5" />}>Inventory / warehouse</Info>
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
                  {!toInventory && (
                    <>
                      <Info icon={<Building2 className="h-3.5 w-3.5" />}>{o.site?.contactPerson}</Info>
                      <Info icon={<Phone className="h-3.5 w-3.5" />}>{o.site?.contactNumber}</Info>
                    </>
                  )}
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
