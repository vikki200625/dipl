"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Pencil, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { apiFetch, apiPatch, apiDelete } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inrText, qtyDual, shortDate } from "@/lib/format";
import { mulTexts } from "@/lib/exact-money";

interface ProjectRef {
  _id: string;
  projectId: string;
  name: string;
}
interface Detail {
  material: {
    productId: string;
    name: string;
    make?: string;
    modelNo?: string;
    size?: string;
    unit: string;
    billingType?: "billable" | "non-billable";
    countedUnit?: string;
    countedUnitSize?: number;
    minStock: number;
  };
  stock: { quantity: number; quantityToDispatch: number; purchasePrice: number; purchasePriceExact?: string; totalValue: number; totalValueExact?: string };
  projects: { project: ProjectRef; dispatched: number; inTransit: number; consumed: number; returned: number; lastAt: string }[];
  recentMovements: {
    _id: string;
    type: "dispatch" | "consumed" | "returned";
    quantity: number;
    rate: number;
    rateExact?: string;
    value?: number;
    valueExact?: string;
    deliveryStatus: string;
    date: string;
    project: ProjectRef | null;
  }[];
}

const MOVE_LABEL = { dispatch: "Dispatched", consumed: "Consumed", returned: "Returned" } as const;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-paper-200 bg-paper-100/60 px-3 py-2.5">
      <div className="text-[11px] uppercase tracking-wider text-ink-400">{label}</div>
      <div className="tnum mt-0.5 text-[15px] font-medium text-ink-900">{value}</div>
    </div>
  );
}

export function StockQuickView(props: { stockId: string | null; onClose: () => void; onChanged: () => void }) {
  // Keyed by id so each row opens with fresh state.
  return props.stockId ? <QuickViewBody key={props.stockId} {...props} stockId={props.stockId} /> : null;
}

function QuickViewBody({ stockId, onClose, onChanged }: { stockId: string; onClose: () => void; onChanged: () => void }) {
  const canEdit = usePermission("inventory.edit");
  const canSetTerms = usePermission("product.edit");
  const canDelete = usePermission("product.delete");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: "", make: "", modelNo: "", size: "", unit: "", billingType: "billable", minStock: "", purchasePrice: "", quantity: "", quantityReason: "", rateReason: "" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const canAdjust = usePermission("inventory.adjust");

  const load = useCallback(() => {
    apiFetch(`/api/inventory/stock/${stockId}`).then((j) => {
      if (j.success) setDetail(j.data);
      else setError(j.error?.message ?? "Could not load this material");
    });
  }, [stockId]);

  useEffect(() => {
    load();
  }, [load]);

  function startEdit() {
    if (!detail) return;
    setForm({
      name: detail.material.name,
      make: detail.material.make ?? "",
      modelNo: detail.material.modelNo ?? "",
      size: detail.material.size ?? "",
      unit: detail.material.unit,
      billingType: detail.material.billingType ?? "billable",
      minStock: String(detail.material.minStock ?? 0),
      purchasePrice: String(detail.stock.purchasePrice),
      quantity: String(detail.stock.quantityToDispatch),
      quantityReason: "",
      rateReason: "",
    });
    setSaveError("");
    setEditing(true);
  }

  // The correction edits what is physically available to dispatch. Units already sent (dispatched,
  // delivered or committed to a requirement) are not touched; the server's lifetime total is
  // rebuilt as sent + available.
  const sentOut = detail ? detail.stock.quantity - detail.stock.quantityToDispatch : 0;
  const quantityChanged = !!detail && Number(form.quantity) !== detail.stock.quantityToDispatch;
  const rateChanged = !!detail && Number(form.purchasePrice) !== detail.stock.purchasePrice;

  async function save() {
    if (quantityChanged && !form.quantityReason.trim())
      return setSaveError("Add a reason for the quantity change.");
    if (rateChanged && !form.rateReason.trim())
      return setSaveError("Add a reason for the rate change.");
    setSaving(true);
    setSaveError("");
    const res = await apiPatch(`/api/inventory/stock/${stockId}`, {
      name: form.name,
      make: form.make,
      modelNo: form.modelNo,
      size: form.size,
      unit: form.unit,
      billingType: form.billingType,
      minStock: Number(form.minStock || 0),
      purchasePrice: Number(form.purchasePrice || 0),
      quantity: sentOut + Number(form.quantity || 0),
      quantityReason: form.quantityReason.trim() || undefined,
      rateReason: form.rateReason.trim() || undefined,
    });
    setSaving(false);
    if (res.success === false) {
      setSaveError(res.error?.message ?? "Could not save the changes");
      return;
    }
    setEditing(false);
    load();
    onChanged();
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const m = detail?.material;

  async function confirmDeleteMaterial() {
    setDeleting(true);
    setDeleteError("");
    const res = await apiDelete(`/api/inventory/stock/${stockId}`);
    setDeleting(false);
    if (res.success === false) {
      setDeleteError(res.error?.message ?? "Could not delete this material");
      return;
    }
    setConfirmDelete(false);
    onChanged();
    onClose();
  }

  return (
    <Modal open onClose={onClose} title={editing ? "Edit material" : (m?.name ?? "Stock line")} maxWidth="max-w-3xl">
      {error && <p className="text-[13px] text-neg">{error}</p>}
      {!detail && !error && <div className="h-40 animate-pulse bg-paper-100" />}

      {detail && m && !editing && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-600">
            <span className="font-mono text-ink-700">{m.productId}</span>
            {m.size && <Chip tone="slate">{m.size}</Chip>}
            {m.billingType === "non-billable" ? <Chip tone="green">Non-billable</Chip> : <Chip tone="slate">Billable</Chip>}
            {m.make && <span>{m.make}</span>}
            {m.modelNo && <span className="text-ink-400">· {m.modelNo}</span>}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Stat label="On hand" value={qtyDual(detail.stock.quantity, m.unit, m.name, m.countedUnit, m.countedUnitSize)} />
            <Stat label="Available" value={qtyDual(detail.stock.quantityToDispatch, m.unit, m.name, m.countedUnit, m.countedUnitSize)} />
            <Stat label="Rate (latest)" value={inrText(detail.stock.purchasePriceExact, detail.stock.purchasePrice)} />
            <Stat label="Value in stock" value={inrText(detail.stock.totalValueExact, detail.stock.totalValue)} />
          </div>

          <section className="space-y-2">
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-ink-400">Sent to projects</h3>
            {detail.projects.length === 0 ? (
              <p className="text-[13px] text-ink-400">Not sent to any project yet.</p>
            ) : (
              <div className="overflow-x-auto border border-paper-200">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Project</th>
                      <th className="th text-right">Delivered</th>
                      <th className="th text-right">In transit</th>
                      <th className="th text-right">Consumed</th>
                      <th className="th text-right">Last</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.projects.map((p) => (
                      <tr key={p.project._id}>
                        <td className="td">
                          <div className="font-medium text-ink-900">{p.project.name}</div>
                          <div className="font-mono text-[11.5px] text-ink-400">{p.project.projectId}</div>
                        </td>
                        <td className="tdn">{qtyDual(p.dispatched, m.unit, m.name, m.countedUnit, m.countedUnitSize)}</td>
                        <td className="tdn">{p.inTransit ? qtyDual(p.inTransit, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}</td>
                        <td className="tdn">{p.consumed ? qtyDual(p.consumed, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}</td>
                        <td className="tdn">{shortDate(p.lastAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-ink-400">History and price</h3>
            {detail.recentMovements.length === 0 ? (
              <p className="text-[13px] text-ink-400">No movements yet.</p>
            ) : (
              <div className="overflow-x-auto border border-paper-200">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Date</th>
                      <th className="th">Project</th>
                      <th className="th">Movement</th>
                      <th className="th text-right">Qty</th>
                      <th className="th text-right">Rate</th>
                      <th className="th text-right">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.recentMovements.map((r) => (
                      <tr key={r._id}>
                        <td className="td whitespace-nowrap">{shortDate(r.date)}</td>
                        <td className="td">{r.project?.name ?? "—"}</td>
                        <td className="td">
                          {MOVE_LABEL[r.type]}
                          {r.type === "dispatch" && r.deliveryStatus !== "delivered" && (
                            <span className="ml-1.5 text-[11.5px] text-ink-400">
                              ({r.deliveryStatus === "in_transit" ? "in transit" : "requested"})
                            </span>
                          )}
                        </td>
                        <td className="tdn">{qtyDual(r.quantity, m.unit, m.name, m.countedUnit, m.countedUnitSize)}</td>
                        <td className="tdn">{inrText(r.rateExact, r.rate)}</td>
                        <td className="tdn">{inrText(r.valueExact ?? (r.value === undefined ? mulTexts(r.quantity, r.rateExact ?? r.rate) : undefined), r.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-paper-200 pt-4">
            <div className="flex items-center gap-2">
              {canEdit && (
                <Button variant="secondary" onClick={startEdit}>
                  <Pencil className="h-3.5 w-3.5" /> Edit material
                </Button>
              )}
              {canDelete && (
                <Button variant="secondary" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </Button>
              )}
            </div>
            <Link href={`/inventory/stock/${stockId}`} className="btn-primary">
              View full details <ArrowUpRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      )}

      <Modal open={confirmDelete} onClose={() => !deleting && setConfirmDelete(false)} title="Delete material" maxWidth="max-w-sm">
        <p className="text-[13px] text-ink-600">
          Remove <span className="font-medium text-ink-900">{m?.name}</span> ({m?.productId}) from the catalogue? It will
          no longer appear in the SKU master or inventory list. Past orders, invoices and dispatch history stay intact.
        </p>
        {deleteError && <p className="mt-2 text-[13px] text-neg">{deleteError}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmDelete(false)} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={confirmDeleteMaterial} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </Modal>

      {detail && editing && (
        <div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormInput label="Code" value={detail.material.productId} disabled className="opacity-70" />
            <FormInput label="Name" required value={form.name} onChange={set("name")} />
            <FormInput label="Make" value={form.make} onChange={set("make")} />
            <FormInput label="Model" value={form.modelNo} onChange={set("modelNo")} />
            <FormInput label="Size" value={form.size} onChange={set("size")} />
            <FormInput label="Unit" required value={form.unit} onChange={set("unit")} />
            <FormSelect label="Billing" value={form.billingType} onChange={set("billingType")} disabled={!canSetTerms}>
              <option value="billable">Billable — charged to the customer</option>
              <option value="non-billable">Non-billable — DIPL&apos;s own cost</option>
            </FormSelect>
            <FormInput label="Rate (₹)" type="number" min={0} step="0.01" value={form.purchasePrice} onChange={set("purchasePrice")} disabled={!canSetTerms} />
            <FormInput label="Reorder level" type="number" min={0} value={form.minStock} onChange={set("minStock")} />
            {/* Always visible: a correction must never look impossible. Without
                the adjust permission it is disabled with a plain explanation
                instead of silently missing. */}
            <FormInput
              label={`Available to dispatch — physical count (${form.unit})`}
              type="number"
              min={0}
              value={form.quantity}
              onChange={set("quantity")}
              disabled={!canAdjust}
              error={!canAdjust ? "Your role can't correct stock quantities (needs inventory.adjust)" : undefined}
            />
          </div>
          {rateChanged && (
            <div className="mt-3">
              <FormInput
                label="Reason for the rate change"
                required
                value={form.rateReason}
                onChange={set("rateReason")}
                placeholder="e.g. Vendor revised pricing from 1 Jan"
              />
            </div>
          )}
          {canAdjust && quantityChanged && (
            <div className="mt-3">
              <p className="text-[12px] text-ink-500">
                {Number(form.quantity) - (detail?.stock.quantityToDispatch ?? 0) >= 0 ? "+" : ""}
                {(Number(form.quantity) - (detail?.stock.quantityToDispatch ?? 0)).toLocaleString("en-IN")} {form.unit} from the current{" "}
                {(detail?.stock.quantityToDispatch ?? 0).toLocaleString("en-IN")} {form.unit} available
              </p>
              <FormInput
                label="Reason for the quantity change"
                required
                value={form.quantityReason}
                onChange={set("quantityReason")}
                placeholder="e.g. Physical stock count on 12 Dec found a shortfall"
                className="mt-2"
              />
            </div>
          )}
          {saveError && <p className="mt-3 text-[13px] text-neg">{saveError}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
