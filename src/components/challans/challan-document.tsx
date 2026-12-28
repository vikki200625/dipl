"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Building2, Download, FolderKanban, MapPin, Pencil, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { Chip } from "@/components/ui/status-badge";
import { Modal } from "@/components/ui/modal";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { usePermission } from "@/hooks/use-permission";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import { PO_LETTERHEAD } from "@/config/brand";
import { inr, inrFull, qtyDual, countedUnitOf, shortDate } from "@/lib/format";
import { mergeSends, rowQty } from "@/lib/pieces";
import { mulTexts, sumTexts } from "@/lib/exact-money";
import { rupeesInWords } from "@/lib/number-words";
import { ChallanPricingSummary } from "./challan-pricing-summary";

interface Line {
  _id: string;
  productId: string;
  quantity: number;
  rate: number;
  rateExact?: string;
  value: number;
  deliveryStatus: "in_transit" | "delivered";
  billingType?: "billable" | "non-billable";
  complimentary?: boolean;
  referenceNo?: string;
  receiverName?: string;
  receiverPhone?: string;
  material?: { name: string; make?: string; size?: string; unit: string; countedUnit?: string; countedUnitSize?: number };
  pieces?: number;
  piecesFor?: number;
  sendId?: string;
}

interface Challan {
  _id: string;
  challanNo: string;
  dispatchDate: string;
  createdAt: string;
  transportMode: "Road" | "Rail" | "Air";
  vehicleNumber?: string;
  ewayBillNo?: string;
  reason: string;
  placeOfSupply?: string;
  timeOfSupply?: string;
  consigneeGst?: string;
  consigneeStateName?: string;
  consigneeStateCode?: string;
  gstPercent: number;
  deliveryCost?: number;
  project: {
    _id: string;
    projectId: string;
    name: string;
    location?: string;
    customer?: { companyName: string; address?: string; city?: string; state?: string; pincode?: string; gst?: string; phone?: string; contactPerson?: string };
  };
  site?: { name?: string; address?: string; city?: string; state?: string; pincode?: string; contactPerson?: string; contactNumber?: string } | null;
  createdBy?: { name: string } | null;
  lines: Line[];
}

const paperDate = (d: string | Date) =>
  new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, " / ");

const cell = "border border-black px-1.5 py-1";

function Info({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  if (!children) return null;
  return (
    <div className="flex items-start gap-2 text-[13px] text-ink-700">
      <span className="mt-0.5 text-ink-400 shrink-0">{icon}</span>
      <span>{children}</span>
    </div>
  );
}

function Detail({ label, value }: { label: string; value?: ReactNode }) {
  return (
    <div>
      <div className="text-[11.5px] text-ink-400">{label}</div>
      <div className="text-[13px] text-ink-900">{value || "—"}</div>
    </div>
  );
}

function PaperPair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <b>{label}:</b> {children || "____________________"}
    </div>
  );
}

function TransportModal({ challan, onClose, onSaved }: { challan: Challan; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    transportMode: challan.transportMode,
    vehicleNumber: challan.vehicleNumber ?? "",
    ewayBillNo: challan.ewayBillNo ?? "",
    reason: challan.reason ?? "Transfer",
    placeOfSupply: challan.placeOfSupply ?? "",
    timeOfSupply: challan.timeOfSupply ?? "",
    consigneeGst: challan.consigneeGst ?? "",
    consigneeStateName: challan.consigneeStateName ?? "",
    consigneeStateCode: challan.consigneeStateCode ?? "",
    gstPercent: String(challan.gstPercent ?? 18),
    deliveryCost: String(challan.deliveryCost ?? ""),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    setSaving(true);
    setError("");
    const res = await apiPatch(`/api/challans/${challan._id}`, form);
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not save.");
    onSaved();
    onClose();
  }

  return (
    <Modal open onClose={() => !saving && onClose()} title="Fill details" maxWidth="max-w-xl">
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormSelect label="Transportation mode" value={form.transportMode} onChange={(e) => set("transportMode", e.target.value)}>
            <option>Road</option>
            <option>Rail</option>
            <option>Air</option>
          </FormSelect>
          <FormInput label="Vehicle number" value={form.vehicleNumber} onChange={(e) => set("vehicleNumber", e.target.value)} />
          <FormInput label="E-Way bill no (if required)" value={form.ewayBillNo} onChange={(e) => set("ewayBillNo", e.target.value)} />
          <FormInput label="Reason for delivery" value={form.reason} onChange={(e) => set("reason", e.target.value)} />
          <FormInput label="Place of supply" value={form.placeOfSupply} onChange={(e) => set("placeOfSupply", e.target.value)} />
          <FormInput label="Time of supply" value={form.timeOfSupply} onChange={(e) => set("timeOfSupply", e.target.value)} />
          <FormInput label="Consignee's state" value={form.consigneeStateName} onChange={(e) => set("consigneeStateName", e.target.value)} />
          <FormInput label="Consignee's state code" value={form.consigneeStateCode} onChange={(e) => set("consigneeStateCode", e.target.value)} />
          <FormInput label="Consignee's GST number" value={form.consigneeGst} onChange={(e) => set("consigneeGst", e.target.value)} />
          <FormInput label="GST %" type="number" min="0" max="28" value={form.gstPercent} onChange={(e) => set("gstPercent", e.target.value)} />
          <FormInput
            label="Delivery cost (₹)"
            type="number"
            min={0}
            step="0.01"
            value={form.deliveryCost}
            onChange={(e) => set("deliveryCost", e.target.value)}
          />
        </div>
        {error && <p className="text-[13px] text-neg">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function EditPricesModal({ challan, onClose, onSaved }: { challan: Challan; onClose: () => void; onSaved: () => void }) {
  const lines = challan.lines;
  const [rates, setRates] = useState<Record<string, string>>(
    Object.fromEntries(lines.map((l) => [l._id, l.rate ? String(l.rate) : ""]))
  );
  const [acknowledged, setAcknowledged] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const changed = lines.filter((l) => {
    const typed = rates[l._id];
    return typed !== "" && Number(typed) !== l.rate;
  });
  const deliveredChanged = changed.filter((l) => l.deliveryStatus === "delivered");
  const blocked = (deliveredChanged.length > 0 && !acknowledged) || (deliveredChanged.length > 0 && !reason.trim());

  async function save() {
    setSaving(true);
    setError("");
    for (const l of changed) {
      const res = await apiPatch(`/api/dispatches/${l._id}`, {
        rate: Number(rates[l._id]),
        ...(l.deliveryStatus === "delivered" ? { reason: reason.trim() } : {}),
      });
      if (res.success === false) {
        setSaving(false);
        return setError(res.error?.message ?? `Could not save the rate for ${l.material?.name ?? l.productId}.`);
      }
    }
    setSaving(false);
    onSaved();
    onClose();
  }

  return (
    <Modal open onClose={() => !saving && onClose()} title="Edit prices" maxWidth="max-w-xl">
      <div className="space-y-4">
        <div className="space-y-3">
          {lines.map((l) => (
            <div key={l._id} className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-ink-900 truncate">{l.material?.name ?? l.productId}</div>
                <div className="text-[11.5px] text-ink-400">
                  {l.productId}
                  {l.material?.size && ` · ${l.material.size}`} · qty {l.quantity}
                  {l.deliveryStatus === "delivered" && <span className="ml-1.5 chip bg-pos/10 text-pos">Delivered</span>}
                </div>
              </div>
              <div className="w-32 shrink-0">
                <FormInput
                  label="Rate (₹)"
                  type="number"
                  min={0}
                  step="0.01"
                  value={rates[l._id] ?? ""}
                  onChange={(e) => setRates((r) => ({ ...r, [l._id]: e.target.value }))}
                />
              </div>
            </div>
          ))}
        </div>
        {deliveredChanged.length > 0 && (
          <label className="flex items-start gap-2.5 bg-amber-50 ring-1 ring-amber-200 px-3.5 py-3 text-[12.5px] text-amber-900 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-800">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 shrink-0"
            />
            <span>
              {deliveredChanged.length === 1
                ? "This material has already been delivered."
                : `${deliveredChanged.length} of these materials have already been delivered.`}{" "}
              Changing the rate updates figures already used in the project&apos;s cost reports and GRN value. I understand and want to save anyway.
            </span>
          </label>
        )}
        {deliveredChanged.length > 0 && (
          <FormInput
            label="Reason for the rate change"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Vendor revised pricing after delivery"
          />
        )}
        {error && <p className="text-[13px] text-neg">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving || changed.length === 0 || blocked}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function ChallanDocument({ challanId }: { challanId: string }) {
  const router = useRouter();
  const canEdit = usePermission("inventory.issue");
  const [state, setState] = useState<{ id: string; challan?: Challan; error?: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [editingPrices, setEditingPrices] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    apiFetch(`/api/challans/${challanId}`)
      .then((j) => {
        if (!live) return;
        setState(j.success ? { id: challanId, challan: j.data } : { id: challanId, error: j.error?.message ?? "Could not load the challan" });
      })
      .catch(() => {
        if (live) setState({ id: challanId, error: "Network error" });
      });
    return () => {
      live = false;
    };
  }, [challanId, reload]);

  const current = state && state.id === challanId ? state : null;
  const c = current?.challan;

  function download() {
    if (!c) return;
    const previous = document.title;
    document.title = `Delivery Challan ${c.challanNo}`;
    const restore = () => {
      document.title = previous;
      window.removeEventListener("afterprint", restore);
    };
    window.addEventListener("afterprint", restore);
    window.print();
  }

  const cust = c?.project.customer;
  // A direct-from-inventory dispatch has whoever signed for it on-site, not the
  // project's default site contact — prefer that when it's on the line.
  const receiverName = c?.lines.find((l) => l.receiverName)?.receiverName || c?.site?.contactPerson;
  const receiverPhone = c?.lines.find((l) => l.receiverPhone)?.receiverPhone || c?.site?.contactNumber;
  const consigneeState = c?.consigneeStateName || c?.site?.state || cust?.state || "";
  const consigneeStateLabel = consigneeState && c?.consigneeStateCode ? `${consigneeState}(${c.consigneeStateCode})` : consigneeState;
  const consigneeGst = c?.consigneeGst || cust?.gst;
  const consigneeAddress =
    [c?.site?.address, c?.site?.city, c?.site?.pincode].filter(Boolean).join(", ") ||
    [cust?.address, cust?.city, cust?.pincode].filter(Boolean).join(", ") ||
    c?.project.location ||
    "";
  const intraState = !consigneeState || consigneeState.toLowerCase().includes(PO_LETTERHEAD.state.toLowerCase());
  const g = c?.gstPercent ?? 18;
  const cgst = intraState ? g / 2 : 0;
  const sgst = intraState ? g / 2 : 0;
  const igst = intraState ? 0 : g;

  const rows = (c?.lines ?? []).map((l) => {
    const free = l.billingType === "non-billable" || l.complimentary === true;
    const taxable = free ? 0 : l.quantity * l.rate;
    return { ...l, free, taxable, total: taxable * (1 + g / 100) };
  });
  const totalQty = rows.reduce((s, r) => s + r.quantity, 0);
  const totalTaxable = rows.reduce((s, r) => s + r.taxable, 0);
  const grand = rows.reduce((s, r) => s + r.total, 0);
  // What the goods on this challan cost us at their batch rates, free issue included (exact, screen only).
  const costOf = (r: { quantity: number; rate: number; rateExact?: string }) => mulTexts(r.quantity, r.rateExact ?? String(r.rate ?? 0));
  const costTotal = sumTexts(rows.map(costOf));
  const freeCostTotal = sumTexts(rows.filter((r) => r.free).map(costOf));
  const sent = rows.filter((r) => r.deliveryStatus === "in_transit").length;
  // On paper the price batches of one counted pipe send print as a single line: "63 MTR (10 pc)".
  const paperLines = mergeSends(rows);
  const paperRows = Math.max(5, paperLines.length);

  return (
    <div className="space-y-8">
      <style>{`
        @media print {
          @page { size: A4; margin: 10mm; }
          body * { visibility: hidden !important; }
          #challan-paper, #challan-paper * { visibility: visible !important; }
          #challan-paper { position: absolute; left: 0; top: 0; width: 100%; }
        }
      `}</style>

      <div className="space-y-8 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={() => router.back()} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 hover:text-ink-900">
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>
          <div className="flex gap-2">
            {canEdit && c && (
              <Button variant="secondary" onClick={() => setEditingPrices(true)}>
                <Pencil className="h-4 w-4" /> Edit prices
              </Button>
            )}
            {canEdit && c && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" /> Fill details
              </Button>
            )}
            <Button onClick={download} disabled={!c}>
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
        ) : current.error || !c ? (
          <p className="text-[13px] text-neg">{current.error}</p>
        ) : (
          <>
            <div className="card-pad flex flex-wrap items-center justify-between gap-6">
              <div className="flex items-center gap-5 min-w-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={PO_LETTERHEAD.logo} alt="DIPL" className="h-24 w-auto shrink-0" />
                <div className="min-w-0">
                  <div className="kicker">Delivery challan</div>
                  <h1 className="mt-1 font-serif text-[30px] sm:text-[38px] leading-[1.1] tracking-tight text-ink-900">{c.challanNo}</h1>
                  <p className="mt-1 text-[13px] text-ink-500">
                    Dispatched {shortDate(c.dispatchDate)} · issued under Rule 55 of the CGST Rules, 2017
                  </p>
                </div>
              </div>
              <Chip tone={sent > 0 ? "blue" : "green"}>{sent > 0 ? `${sent} still in transit` : "All delivered"}</Chip>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiCard title="Goods value" value={inr(totalTaxable)} subtitle="taxable value" />
              <KpiCard title="Total with GST" value={inr(grand)} subtitle={intraState ? `CGST ${cgst}% + SGST ${sgst}%` : `IGST ${igst}%`} />
              <KpiCard title="Items" value={rows.length} subtitle={`${totalQty} units`} />
              <KpiCard title="Vehicle" value={c.vehicleNumber || "Not set"} subtitle={`By ${c.transportMode.toLowerCase()}`} />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
              <div className="lg:col-span-2 space-y-6">
                <section className="card overflow-hidden">
                  <div className="px-5 py-4 border-b border-paper-200">
                    <h2 className="font-serif text-[20px] text-ink-900">Goods dispatched</h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px]">
                      <thead>
                        <tr>
                          <th className="th w-10">#</th>
                          <th className="th">Description</th>
                          <th className="th text-right">Qty</th>
                          <th className="th text-right">Rate (batch)</th>
                          <th className="th text-right">Taxable value</th>
                          <th className="th">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => (
                          <tr key={r._id}>
                            <td className="td text-ink-400">{i + 1}</td>
                            <td className="td">
                              <div className="font-medium text-ink-900">
                                {r.material?.name ?? r.productId}
                                {r.free && <span className="ml-1.5 chip bg-pos/10 text-pos">Free issue</span>}
                              </div>
                              {(r.material?.size || r.material?.make || r.referenceNo) && (
                                <div className="font-mono text-[11.5px] text-ink-400">
                                  {[r.material?.size, r.material?.make, r.referenceNo].filter(Boolean).join(" · ")}
                                </div>
                              )}
                            </td>
                            <td className="tdn">{r.pieces ? rowQty(r, r.material?.unit) : qtyDual(r.quantity, r.material?.unit, r.material?.name, r.material?.countedUnit, r.material?.countedUnitSize)}</td>
                            <td className="tdn">{inrFull(r.rateExact ?? String(r.rate ?? 0))}</td>
                            <td className="tdn">
                              {r.free ? (
                                <span className="text-ink-400" title="Free issue — at cost, not charged">
                                  {inrFull(costOf(r))}
                                  <span className="block text-[11px]">at cost, not charged</span>
                                </span>
                              ) : (
                                inr(r.taxable)
                              )}
                            </td>
                            <td className="td">
                              <Chip tone={r.free ? "green" : r.deliveryStatus === "delivered" ? "green" : "blue"}>
                                {r.free ? "Free issue" : r.deliveryStatus === "delivered" ? "Delivered" : "In transit"}
                              </Chip>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-paper-100/60 font-semibold text-ink-900">
                          <td className="td" colSpan={2}>Total</td>
                          <td className="tdn">{totalQty.toLocaleString("en-IN")}</td>
                          <td className="tdn" />
                          <td className="tdn">{inrFull(sumTexts(rows.map(costOf)))}</td>
                          <td className="td" />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-paper-200 px-5 py-3 text-[13px]">
                    <span className="text-ink-400">{rupeesInWords(grand)}</span>
                    <span className="font-semibold text-ink-900 tnum">Total {inr(grand)}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-paper-200 bg-paper-100/60 px-5 py-3 text-[13px]">
                    <span className="text-ink-500">
                      Cost of goods sent, at batch rates
                      {freeCostTotal !== "0" && <> · free issue {inrFull(freeCostTotal)}</>}
                    </span>
                    <span className="font-semibold text-ink-900 tnum">{inrFull(costTotal)}</span>
                  </div>
                </section>
              </div>

              <div className="space-y-6">
                <section className="card-pad space-y-3">
                  <div className="kicker">Transport</div>
                  <div className="grid grid-cols-2 gap-3">
                    <Detail label="Mode" value={c.transportMode} />
                    <Detail label="Vehicle" value={c.vehicleNumber} />
                    <Detail label="E-way bill" value={c.ewayBillNo} />
                    <Detail label="Reason" value={c.reason} />
                    <Detail label="Place of supply" value={c.placeOfSupply} />
                    <Detail label="Time of supply" value={c.timeOfSupply || new Date(c.createdAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} />
                  </div>
                </section>

                <section className="card-pad space-y-3">
                  <div className="kicker">Consignor · shipped from</div>
                  <div className="text-[14px] font-medium text-ink-900">{PO_LETTERHEAD.name}</div>
                  <Info icon={<MapPin className="h-3.5 w-3.5" />}>{PO_LETTERHEAD.address}</Info>
                  <Info icon={<Phone className="h-3.5 w-3.5" />}>{PO_LETTERHEAD.mobile}</Info>
                  <div className="text-[12px] text-ink-400">
                    GSTIN {PO_LETTERHEAD.gstn} · {PO_LETTERHEAD.state} ({PO_LETTERHEAD.stateCode})
                  </div>
                </section>

                <section className="card-pad space-y-3">
                  <div className="kicker">Consignee · shipped to</div>
                  <div className="text-[14px] font-medium text-ink-900">{cust?.companyName ?? c.project.name}</div>
                  <Info icon={<FolderKanban className="h-3.5 w-3.5" />}>
                    <Link href={`/projects/${c.project._id}`} className="link">
                      {c.project.projectId} · {c.project.name}
                    </Link>
                  </Info>
                  <Info icon={<MapPin className="h-3.5 w-3.5" />}>{consigneeAddress}</Info>
                  <Info icon={<Building2 className="h-3.5 w-3.5" />}>{receiverName}</Info>
                  <Info icon={<Phone className="h-3.5 w-3.5" />}>{receiverPhone}</Info>
                  <div className="text-[12px] text-ink-400">
                    {consigneeGst ? `GSTIN ${consigneeGst}` : "GSTIN not on file"}
                    {consigneeStateLabel && ` · ${consigneeStateLabel}`}
                  </div>
                </section>

                <ChallanPricingSummary rows={rows} gstPercent={g} intraState={intraState} />
              </div>
            </div>
          </>
        )}
      </div>

      {/* ── Paper version: shown only when printing / saving as PDF ── */}
      {c && (
        <div id="challan-paper" className="hidden print:block mx-auto w-full max-w-[900px] bg-white text-black text-[11px] leading-snug">
          <div className="relative text-center border border-black px-3 py-2 min-h-[110px]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={PO_LETTERHEAD.logo} alt="DIPL" className="absolute right-3 top-1 h-[100px] w-auto" />
            <div className="text-[20px] font-bold">{PO_LETTERHEAD.name}</div>
            <div className="px-28">{PO_LETTERHEAD.address}</div>
            <div>
              GSTIN: {PO_LETTERHEAD.gstn} | Contact: {PO_LETTERHEAD.mobile} / {PO_LETTERHEAD.email}
            </div>
          </div>

          <div className="border-x border-b border-black text-center py-1">
            <div className="text-[16px] font-bold tracking-wide">DELIVERY CHALLAN</div>
            <div className="text-[10px]">(Issued under Rule 55 of the CGST Rules, 2017)</div>
            <div className="text-[10px]">Challan Copy: Original for Consignee | Duplicate for Transporter | Triplicate for Consignor</div>
          </div>

          <div className="grid grid-cols-2 border-x border-b border-black">
            <div className="border-r border-black p-2 space-y-1">
              <div className="font-bold underline">Dispatch &amp; Transport Details</div>
              <PaperPair label="Challan No">{c.challanNo}</PaperPair>
              <PaperPair label="Transportation Mode">{c.transportMode}</PaperPair>
              <PaperPair label="Vehicle Number">{c.vehicleNumber}</PaperPair>
              <PaperPair label="E-Way Bill No (if req)">{c.ewayBillNo}</PaperPair>
            </div>
            <div className="p-2 space-y-1">
              <div className="font-bold underline">Challan Details</div>
              <PaperPair label="Challan Date">{paperDate(c.dispatchDate)}</PaperPair>
              <PaperPair label="Time of Supply">
                {c.timeOfSupply || new Date(c.createdAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
              </PaperPair>
              <PaperPair label="Place of Supply">{c.placeOfSupply}</PaperPair>
              <PaperPair label="Reason for Delivery">{c.reason}</PaperPair>
            </div>
          </div>

          <div className="border-x border-b border-black px-2 py-1 font-bold">Details of Parties:</div>
          <div className="grid grid-cols-2 border-x border-b border-black">
            <div className="border-r border-black p-2 space-y-1">
              <div className="font-bold underline">Consignor (Sender / Shipped From)</div>
              <PaperPair label="Name">{PO_LETTERHEAD.name}</PaperPair>
              <PaperPair label="Address">{PO_LETTERHEAD.address}</PaperPair>
              <PaperPair label="State &amp; Code">
                {PO_LETTERHEAD.state} ({PO_LETTERHEAD.stateCode})
              </PaperPair>
              <PaperPair label="GSTIN / UIN">{PO_LETTERHEAD.gstn}</PaperPair>
            </div>
            <div className="p-2 space-y-1">
              <div className="font-bold underline">Consignee (Receiver / Shipped To)</div>
              <PaperPair label="Name">{cust?.companyName ?? c.project.name}</PaperPair>
              <PaperPair label="Address">{consigneeAddress}</PaperPair>
              <PaperPair label="State &amp; Code">{consigneeStateLabel}</PaperPair>
              <PaperPair label="GSTIN / UIN">{consigneeGst}</PaperPair>
              <PaperPair label="Receiver's Name">{receiverName}</PaperPair>
              <PaperPair label="Receiver's Phone">{receiverPhone}</PaperPair>
            </div>
          </div>

          <div className="border-x border-b border-black px-2 py-1 font-bold">Item / Goods Description Table:</div>
          <table className="w-full border-collapse text-[10px]">
            <thead>
              <tr className="font-bold text-center">
                <th className={cell}>S.No.</th>
                <th className={cell}>Product Description</th>
                <th className={cell}>HSN Code</th>
                <th className={cell}>UOM</th>
                <th className={cell}>Qty</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: paperRows }).map((_, i) => {
                const r = paperLines[i];
                return (
                  <tr key={i} className="h-7 align-top text-center">
                    <td className={cell}>{r ? `${i + 1}.` : ""}</td>
                    <td className={`${cell} text-left`}>{r ? `${r.material?.name ?? r.productId}${r.material?.size ? ` ${r.material.size}` : ""}` : ""}</td>
                    <td className={cell} />
                    <td className={cell}>{r?.material?.unit}</td>
                    <td className={cell}>
                      {r?.pieces ? rowQty(r) : r?.quantity}
                      {r &&
                        (() => {
                          const counted = countedUnitOf(r.material?.unit, r.material?.name, r.material?.countedUnit, r.material?.countedUnitSize);
                          return counted && ` (${(r.quantity / counted.size).toFixed(2)} ${counted.unit})`;
                        })()}
                    </td>
                  </tr>
                );
              })}
              <tr className="font-bold text-center">
                <td className={cell} colSpan={3}>TOTAL</td>
                <td className={cell} />
                <td className={cell}>{totalQty}</td>
              </tr>
            </tbody>
          </table>

          <div className="border-x border-b border-black px-2 py-1.5 space-y-0.5">
            <div className="font-bold">Terms &amp; Acknowledgement:</div>
            <div className="font-bold">Terms &amp; Conditions:</div>
            <div>1. Goods sent on approval must be returned within the stipulated timeline.</div>
            <div>2. Any transit breakage must be reported immediately upon receipt.</div>
          </div>

          <div className="grid grid-cols-2 gap-10 border-x border-b border-black px-6 pt-14 pb-3 text-center text-[10.5px]">
            <div>
              <div className="border-t border-black pt-1">Receiver&apos;s Signature</div>
              <div>(Name, Date &amp; Company Stamp)</div>
            </div>
            <div>
              <div className="border-t border-black pt-1">Authorized Signatory</div>
              <div>For {PO_LETTERHEAD.name}</div>
            </div>
          </div>
        </div>
      )}

      {editing && c && <TransportModal challan={c} onClose={() => setEditing(false)} onSaved={() => setReload((n) => n + 1)} />}
      {editingPrices && c && <EditPricesModal challan={c} onClose={() => setEditingPrices(false)} onSaved={() => setReload((n) => n + 1)} />}
    </div>
  );
}
