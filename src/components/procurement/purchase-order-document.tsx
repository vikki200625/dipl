"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Building2, Download, FolderKanban, Mail, MapPin, Phone, Warehouse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { PO_LETTERHEAD } from "@/config/brand";
import { inr, qty, shortDate } from "@/lib/format";
import { rupeesInWords } from "@/lib/number-words";

interface Line {
  material: string;
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  rate: number;
  amount: number;
}

interface Order {
  _id: string;
  orderNo: string;
  createdAt: string;
  expectedDate: string;
  destination: "inventory" | "project";
  status: string;
  lines: Line[];
  freight?: number;
  gstPercent?: number;
  paymentTerms?: string;
  notes?: string;
  vendor?: {
    vendorName: string;
    contactPerson?: string;
    phone?: string;
    email?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    gst?: string;
    paymentTerms?: string;
  };
  project?: { _id: string; projectId: string; name: string; location?: string } | null;
  site?: {
    name?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    contactPerson?: string;
    contactNumber?: string;
  } | null;
  createdBy?: { name: string } | null;
}

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const paperDate = (d: string) =>
  new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, ".");

const cell = "border border-black px-2 py-1";

function PaperRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex">
      <div className="w-[140px] shrink-0 text-right font-bold pr-2">{label} :</div>
      <div className="flex-1">{children}</div>
    </div>
  );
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
      <span className="tnum">{inr(value)}</span>
    </div>
  );
}

export function PurchaseOrderDocument({ orderId }: { orderId: string }) {
  const router = useRouter();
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

  // "Download" saves the paper version as a PDF through the browser's print dialog; the file name follows the page title.
  function download() {
    if (!o) return;
    const previous = document.title;
    document.title = `Purchase Order ${o.orderNo}`;
    const restore = () => {
      document.title = previous;
      window.removeEventListener("afterprint", restore);
    };
    window.addEventListener("afterprint", restore);
    window.print();
  }

  const subtotal = o ? o.lines.reduce((s, l) => s + l.amount, 0) : 0;
  const freight = o?.freight ?? 0;
  const taxable = subtotal + freight;
  const gstPercent = o?.gstPercent ?? 18;
  const half = (taxable * gstPercent) / 200;
  const grand = taxable + half * 2;
  const rows = o ? Math.max(8, o.lines.length) : 8;

  const vendorAddress = o?.vendor ? [o.vendor.address, o.vendor.city, o.vendor.state, o.vendor.pincode].filter(Boolean).join(", ") : "";
  const toInventory = o?.destination !== "project";
  const siteAddress = toInventory
    ? PO_LETTERHEAD.address
    : [o?.site?.address, o?.site?.city, o?.site?.state, o?.site?.pincode].filter(Boolean).join(", ") || o?.project?.location || "";
  const paymentTerms = o?.paymentTerms || o?.vendor?.paymentTerms || "";

  return (
    <div className="space-y-8">
      {/* Only the paper version prints; the on-screen version below is hidden when printing. */}
      <style>{`
        @media print {
          @page { size: A4; margin: 10mm; }
          body * { visibility: hidden !important; }
          #po-paper, #po-paper * { visibility: visible !important; }
          #po-paper { position: absolute; left: 0; top: 0; width: 100%; }
        }
      `}</style>

      <div className="space-y-8 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 hover:text-ink-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>
          <Button onClick={download} disabled={!o}>
            <Download className="h-4 w-4" /> Download PDF
          </Button>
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
                            <td className="tdn">{qty(l.quantity, l.unit)}</td>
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
      {o && (
        <div
          id="po-paper"
          className="hidden print:block mx-auto w-full max-w-[900px] bg-white text-black border-2 border-black text-[12px] leading-snug"
        >
          <div className="relative border-b border-black text-center px-3 py-2 min-h-[110px]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={PO_LETTERHEAD.logo} alt="DIPL" className="absolute right-3 top-1 h-[104px] w-auto" />
            <div className="text-[20px] font-bold tracking-wide">{PO_LETTERHEAD.name}</div>
            <div className="text-[11px] font-semibold px-28">{PO_LETTERHEAD.address}</div>
            <div className="text-[14px] font-bold">
              Mobile No. {PO_LETTERHEAD.mobile} &nbsp; {PO_LETTERHEAD.email}
            </div>
            <div className="text-[12px] text-blue-700 underline">GSTN {PO_LETTERHEAD.gstn}</div>
          </div>

          <div className="grid grid-cols-[1fr_auto] border-b border-black">
            <div className="text-center font-bold py-1 border-r border-black self-end">PURCHASE ORDER</div>
            <div className="font-bold">
              <div className="px-2 py-0.5 border-b border-black">P.O.No.{o.orderNo}</div>
              <div className="px-2 py-0.5">P.O. Date:-{paperDate(o.createdAt)}</div>
            </div>
          </div>

          <div className="text-center text-[10px] py-0.5 border-b border-black">
            Please Prepare Challan /Bill in the Name of: <b className="text-[12px]">{PO_LETTERHEAD.billTo}</b>
          </div>

          <div className="grid grid-cols-2 border-b border-black">
            <div className="border-r border-black py-1.5 space-y-1.5">
              <PaperRow label="Suppliers Name"><b>{o.vendor?.vendorName?.toUpperCase()}</b></PaperRow>
              <PaperRow label="Suppliers Address"><b>{vendorAddress || "—"}</b></PaperRow>
              <PaperRow label="Contact Person"><b>{o.vendor?.contactPerson}</b></PaperRow>
              <PaperRow label="Tel"><b>{o.vendor?.phone}</b></PaperRow>
              <PaperRow label="GSTN"><b>{o.vendor?.gst}</b></PaperRow>
            </div>
            <div className="py-1.5 space-y-1.5">
              <PaperRow label="Site Name">
                <b>{toInventory ? "Inventory / Warehouse" : (o.site?.name ?? o.project?.name)?.toUpperCase()}</b>
              </PaperRow>
              <PaperRow label="Site Address">{siteAddress || "—"}</PaperRow>
              <PaperRow label="Contact Person">{toInventory ? "" : o.site?.contactPerson}</PaperRow>
              <PaperRow label="Mobile">{toInventory ? "" : o.site?.contactNumber}</PaperRow>
            </div>
          </div>

          <table className="w-full border-collapse">
            <thead>
              <tr className="font-bold text-[13px]">
                <th className={`${cell} w-12`}>Sr.No</th>
                <th className={cell}>Material Description With Size</th>
                <th className={`${cell} w-14`}>Unit</th>
                <th className={`${cell} w-20`}>Quantity</th>
                <th className={`${cell} w-24`}>Unit Rate</th>
                <th className={`${cell} w-32`}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }).map((_, i) => {
                const l = o.lines[i];
                return (
                  <tr key={i} className="h-8 align-top">
                    <td className={`${cell} text-center`}>{l ? i + 1 : ""}</td>
                    <td className={`${cell} text-center`}>{l ? `${l.name} (${l.productId})` : ""}</td>
                    <td className={`${cell} text-center`}>{l?.unit}</td>
                    <td className={`${cell} text-center`}>{l?.quantity}</td>
                    <td className={`${cell} text-center`}>{l?.rate}</td>
                    <td className={`${cell} text-right`}>{l ? money(l.amount) : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <table className="w-full border-collapse font-bold">
            <tbody>
              {(
                [
                  ["SUBTOTAL", subtotal],
                  ["Freight", freight],
                  ["Taxable Value", taxable],
                  [`SGST ${gstPercent / 2} %`, half],
                  [`CGST ${gstPercent / 2} %`, half],
                ] as [string, number][]
              ).map(([label, v]) => (
                <tr key={label}>
                  <td className="border border-black px-2 py-0.5 text-right">{label}</td>
                  <td className="border border-black px-2 py-0.5 text-right w-40">{money(v)}</td>
                </tr>
              ))}
              <tr>
                <td className="border border-black px-2 py-0.5 text-right text-[13px]">Grand Total</td>
                <td className="border border-black px-2 py-0.5 text-right w-40 text-[13px]">{money(grand)}</td>
              </tr>
            </tbody>
          </table>

          <div className="grid grid-cols-[110px_1fr] border-b border-black">
            <div className="border-r border-black px-2 py-1 font-bold">Payment Terms:</div>
            <div className="px-2 py-1 font-semibold">{paymentTerms || "—"}</div>
          </div>
          <div className="grid grid-cols-[110px_1fr] border-b border-black">
            <div className="border-r border-black px-2 py-1 font-bold">Rs. in words</div>
            <div className="px-2 py-1 font-semibold">{rupeesInWords(grand)}</div>
          </div>
          <div className="border-b border-black px-2 py-1 text-center text-[10px] font-bold">
            Delivery Schedule : {paperDate(o.expectedDate)}
          </div>
          {o.notes && <div className="border-b border-black px-2 py-1 text-[11px]">Notes: {o.notes}</div>}

          <div className="grid grid-cols-3 items-end px-6 pt-10 pb-4 font-bold text-[11px]">
            <div>
              {o.createdBy?.name?.toUpperCase()}
              <div>Prepared By</div>
            </div>
            <div className="text-center">Checked By</div>
            <div className="text-right">Authorised Signatory</div>
          </div>
        </div>
      )}
    </div>
  );
}
