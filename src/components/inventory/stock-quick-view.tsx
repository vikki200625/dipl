"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Pencil, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { FormInput } from "@/components/ui/form-field";
import { apiFetch, apiPatch, apiDelete } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, qty, shortDate } from "@/lib/format";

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
    minStock: number;
  };
  stock: { quantity: number; quantityToDispatch: number; purchasePrice: number; totalValue: number };
  projects: { project: ProjectRef; dispatched: number; inTransit: number; consumed: number; returned: number; lastAt: string }[];
  recentMovements: {
    _id: string;
    type: "dispatch" | "consumed" | "returned";
    quantity: number;
    rate: number;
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
  const canDelete = usePermission("product.delete");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: "", make: "", modelNo: "", size: "", unit: "", minStock: "", purchasePrice: "" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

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
      minStock: String(detail.material.minStock ?? 0),
      purchasePrice: String(detail.stock.purchasePrice),
    });
    setSaveError("");
    setEditing(true);
  }

  async function save() {
    setSaving(true);
    setSaveError("");
    const res = await apiPatch(`/api/inventory/stock/${stockId}`, {
      ...form,
      minStock: Number(form.minStock || 0),
      purchasePrice: Number(form.purchasePrice || 0),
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
            {m.make && <span>{m.make}</span>}
            {m.modelNo && <span className="text-ink-400">· {m.modelNo}</span>}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Stat label="On hand" value={qty(detail.stock.quantity, m.unit)} />
            <Stat label="Available" value={qty(detail.stock.quantityToDispatch, m.unit)} />
            <Stat label="Rate" value={inr(detail.stock.purchasePrice)} />
            <Stat label="Value" value={inr(detail.stock.totalValue)} />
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
                        <td className="tdn">{qty(p.dispatched, m.unit)}</td>
                        <td className="tdn">{p.inTransit ? qty(p.inTransit, m.unit) : "—"}</td>
                        <td className="tdn">{p.consumed ? qty(p.consumed, m.unit) : "—"}</td>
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
                        <td className="tdn">{qty(r.quantity, m.unit)}</td>
                        <td className="tdn">{inr(r.rate)}</td>
                        <td className="tdn">{inr(r.rate * r.quantity)}</td>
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
            <FormInput label="Rate (₹)" type="number" min={0} value={form.purchasePrice} onChange={set("purchasePrice")} />
            <FormInput label="Reorder level" type="number" min={0} value={form.minStock} onChange={set("minStock")} />
          </div>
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
