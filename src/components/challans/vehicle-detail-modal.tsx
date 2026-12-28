"use client";

import { useState } from "react";
import Link from "next/link";
import { FileText, Pencil } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, inrRate, qtyDual, shortDate } from "@/lib/format";
import { rowQty } from "@/lib/pieces";

export interface VehicleItem {
  sku: string;
  name: string;
  quantity: number;
  pieces?: number;
  piecesFor?: number;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  rate: number;
  value: number;
}

export interface VehicleMovement {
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

export interface VehicleTransportUpdate {
  vehicleNumber?: string;
  transportMode: string;
  ewayBillNo?: string;
  deliveryCost: number | null;
}

/**
 * Vehicle-row popup for the Logistics → Vehicles table: the challan's
 * transport details + everything it carried, with an edit mode for the
 * transport fields (vehicle, mode, e-way bill, delivery cost) saved via
 * PATCH /api/challans/[id]. Goods/date/route are read from the challan and
 * its dispatches, so they are shown read-only here.
 */
export function VehicleDetailModal({
  vehicle: v,
  onClose,
  onUpdated,
}: {
  vehicle: VehicleMovement;
  onClose: () => void;
  onUpdated: (updated: VehicleTransportUpdate) => void;
}) {
  const canEdit = usePermission("inventory.issue");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ transportMode: v.transportMode, vehicleNumber: v.vehicleNumber ?? "", ewayBillNo: v.ewayBillNo ?? "", deliveryCost: v.deliveryCost == null ? "" : String(v.deliveryCost) });
  const set = (k: keyof typeof form, val: string) => setForm((f) => ({ ...f, [k]: val }));

  function startEdit() {
    setForm({
      transportMode: v.transportMode,
      vehicleNumber: v.vehicleNumber ?? "",
      ewayBillNo: v.ewayBillNo ?? "",
      deliveryCost: v.deliveryCost == null ? "" : String(v.deliveryCost),
    });
    setError("");
    setEditing(true);
  }

  async function save() {
    if (form.deliveryCost !== "") {
      const cost = Number(form.deliveryCost);
      if (!Number.isFinite(cost) || !(cost >= 0)) return setError("Delivery cost must be a finite, non-negative number");
    }
    setSaving(true);
    setError("");
    const res = await apiPatch(`/api/challans/${v._id}`, {
      transportMode: form.transportMode,
      vehicleNumber: form.vehicleNumber.trim(),
      ewayBillNo: form.ewayBillNo.trim(),
      deliveryCost: form.deliveryCost,
    });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not save.");
    onUpdated({
      transportMode: form.transportMode,
      vehicleNumber: form.vehicleNumber.trim() || undefined,
      ewayBillNo: form.ewayBillNo.trim() || undefined,
      deliveryCost: form.deliveryCost === "" ? v.deliveryCost : Math.round(Number(form.deliveryCost) * 100) / 100,
    });
    setEditing(false);
  }

  const details: Array<[string, string]> = [
    ["Challan", v.challanNo],
    ["Vehicle number", v.vehicleNumber || "—"],
    ["Mode", v.transportMode || "—"],
    ["Date", shortDate(v.dispatchDate)],
    ["Route", v.route],
    ["Project", v.projectName],
    ["E-way bill", v.ewayBillNo || "—"],
    ["Delivery cost", v.deliveryCost == null ? "—" : inr(v.deliveryCost)],
  ];

  return (
    <Modal open onClose={() => !saving && onClose()} title={`${v.challanNo} · Vehicle details`} maxWidth="max-w-2xl">
      <div className="space-y-5">
        {!editing ? (
          <>
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              {details.map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <div className="text-[11px] uppercase tracking-wider text-ink-400">{label}</div>
                  <div className="mt-0.5 truncate text-[13.5px] font-medium text-ink-900" title={value}>{value}</div>
                </div>
              ))}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-ink-900">
                  Items carried <span className="font-normal text-ink-400">({v.items.length})</span>
                </h3>
                <span className="tnum text-[13px] font-semibold text-ink-900">Material value {inr(v.materialValue)}</span>
              </div>
              <div className="max-h-64 overflow-y-auto border border-paper-200">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Material</th>
                      <th className="th text-right">Qty</th>
                      <th className="th text-right">Rate</th>
                      <th className="th text-right">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.items.map((it, i) => (
                      <tr key={`${it.sku}-${i}`}>
                        <td className="td">
                          <div className="text-[13px] font-medium text-ink-900">{it.name}</div>
                          <div className="text-[11.5px] text-ink-400">{it.sku}</div>
                        </td>
                        <td className="tdn">{it.pieces ? rowQty(it, it.unit) : qtyDual(it.quantity, it.unit, it.name, it.countedUnit, it.countedUnitSize)}</td>
                        <td className="tdn">{inrRate(it.rate)}</td>
                        <td className="tdn font-medium">{inr(it.value)}</td>
                      </tr>
                    ))}
                    {v.items.length === 0 && (
                      <tr>
                        <td className="td text-ink-400" colSpan={4}>No dispatched items recorded for this challan.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <Link href={`/challans/${v._id}`} className="inline-flex items-center gap-1 text-[13px] font-medium text-ink-900 hover:text-ink-600" onClick={onClose}>
                <FileText className="h-4 w-4" /> Open full challan
              </Link>
              {canEdit && (
                <Button size="sm" onClick={startEdit}>
                  <Pencil className="h-3.5 w-3.5" /> Edit transport details
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormSelect label="Transportation mode" value={form.transportMode} onChange={(e) => set("transportMode", e.target.value)}>
                <option>Road</option>
                <option>Rail</option>
                <option>Air</option>
              </FormSelect>
              <FormInput label="Vehicle number" value={form.vehicleNumber} onChange={(e) => set("vehicleNumber", e.target.value)} placeholder="e.g. MH48DC4282" />
              <FormInput label="E-Way bill no (if required)" value={form.ewayBillNo} onChange={(e) => set("ewayBillNo", e.target.value)} />
              <FormInput label="Delivery cost (₹)" type="number" min={0} step="0.01" value={form.deliveryCost} onChange={(e) => set("deliveryCost", e.target.value)} placeholder="Leave blank if not entered" />
            </div>
            <p className="text-[12px] text-ink-400">Date, route and items come from the challan&apos;s dispatches and can&apos;t be changed here — open the full challan for everything else.</p>
            {error && <p className="text-[13px] text-neg">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setEditing(false)} disabled={saving}>
                Cancel
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
