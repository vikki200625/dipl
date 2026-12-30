"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { clsx } from "clsx";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FileText,
  ListChecks,
  PackageSearch,
  Pencil,
  Plus,
  Receipt,
  Shuffle,
  Trash2,
} from "lucide-react";
import { SectionHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormInput, FormSelect, FormTextarea } from "@/components/ui/form-field";
import { Chip, Meter, StatusBadge } from "@/components/ui/status-badge";
import { LoadingState } from "@/components/ui/loading-state";
import { EmptyState } from "@/components/ui/empty-state";
import { canDownloadReports } from "@/config/permissions";
import { usePermission, usePermissions, useUserId, useUserRole } from "@/hooks/use-permission";
import { apiDelete, apiFetch, apiPatch, apiPost } from "@/hooks/use-api";
import { inr, inrExact, inrPaise, inrRate, inrShort, inrText, priceBandText, qty, qtyDual, shortDate } from "@/lib/format";
import { rowQty } from "@/lib/pieces";
import { sumTexts } from "@/lib/exact-money";
import type { MaterialRow, ProjectEconomics } from "@/server/services/project-economics";
import { ProjectFormModal, type ProjectInput } from "../project-form";
import { BoqApprovals } from "@/components/projects/boq-approvals";
import { RecentChanges } from "@/components/projects/recent-changes";
import { PendingMaterials } from "@/components/projects/pending-materials";
import { RequirementModal, type RequirementMaterial } from "@/components/projects/requirement-modal";
import { ProjectPurchaseOrders } from "@/components/projects/project-purchase-orders";
import { MaterialArrivedButton } from "@/components/projects/material-arrived-button";
import { NonBillableIssueModal } from "@/components/projects/non-billable-issue-modal";
import { NewTransferModal } from "@/components/transfers/new-transfer-modal";
import { DeleteButton } from "@/components/recycle/delete-button";
import { DownloadReportButton } from "@/components/projects/download-report-button";

interface Overview {
  project: ProjectInput & {
    _id: string;
    projectId: string;
    name: string;
    status: string;
    progress: number;
    customer?: { _id: string; companyName: string; contactPerson?: string; city?: string };
    projectManager?: { _id: string; name: string };
    projectEngineer?: { _id: string; name: string };
  };
  economics: ProjectEconomics;
  materials: MaterialRow[];
  boq: {
    _id: string;
    itemNo: string;
    section?: string;
    description: string;
    unit: string;
    quantity: number;
    /** Missing for a Project Manager. */
    supplyRate?: number;
    installRate?: number;
  }[];
  costs: { _id: string; date: string; type: string; description: string; amount: number; createdBy?: string }[];
  transactions: {
    _id: string;
    type: string;
    quantity: number;
    pieces?: number;
    piecesFor?: number;
    createdAt: string;
    notes?: string;
    product?: { sku: string; name: string; unit: string; purchasePrice?: number; countedUnit?: string; countedUnitSize?: number };
    createdBy?: { name: string };
  }[];
  sites: { _id: string; siteId: string; name: string; city?: string; status: string }[];
  tasks: { _id: string; title: string; status: string; priority: string; dueDate?: string }[];
}

const MOVE_LABEL: Record<string, { label: string; tone: "blue" | "green" | "amber" }> = {
  site_issue: { label: "Dispatch to site", tone: "blue" },
  consumed: { label: "Consumed at site", tone: "green" },
  site_return: { label: "Returned to store", tone: "amber" },
};

/** Display label for a material's issue source — godown stock reads "DIPL Godown", never the raw enum. */
const sourceLabel = (s: "vendor" | "inventory") => (s === "vendor" ? "Vendor" : "DIPL Godown");
const sourceLabels = (m: MaterialRow) =>
  (m.issueSources.length ? m.issueSources : m.allocated > 0 || m.consumed > 0 ? (["inventory"] as const) : []).map(sourceLabel).join(" / ");

/** Exact lot rates behind this material's movements — never a blended average. */
const rateDisplay = (m: MaterialRow) =>
  priceBandText(m.priceBreakdown) ??
  (m.priceBreakdown.length === 1 ? inrExact(m.priceBreakdown[0].rate) : inrExact(m.rate));

/** Exact allocated cost = sum of the lot bands themselves (paise-accurate), not qty × an average rate. */
const bandValueText = (m: MaterialRow) => m.allocatedValueExact ?? String(m.allocatedValue);

const COST_TONE: Record<string, "amber" | "violet" | "slate" | "blue"> = {
  labour: "amber",
  transport: "violet",
  overhead: "slate",
  other: "blue",
};

function Signed({ v, invert }: { v: number; invert?: boolean }) {
  const bad = invert ? v < 0 : v > 0;
  return (
    <span className={clsx("tnum", bad ? "text-neg" : "text-pos")}>
      {v > 0 ? "+" : v < 0 ? "−" : ""}
      {inrShort(Math.abs(v)).replace("−", "")}
    </span>
  );
}

function PnlRow({ label, value, minus, strong }: { label: string; value: number; minus?: boolean; strong?: boolean }) {
  return (
    <div className={clsx("flex items-baseline justify-between gap-4 py-3", strong && "pt-4")}>
      <span className={clsx("text-[13.5px]", strong ? "font-semibold text-ink-900" : "text-ink-600")}>{label}</span>
      <span
        className={clsx(
          "tnum",
          strong ? "font-serif text-[28px] leading-none" : "text-[14px] font-medium text-ink-900",
          strong && (value >= 0 ? "text-pos" : "text-neg")
        )}
      >
        {minus && value > 0 ? "(" : ""}
        {inr(value)}
        {minus && value > 0 ? ")" : ""}
      </span>
    </div>
  );
}

function MaterialStat({
  label,
  value,
  muted,
  strong,
  tone,
  meter,
  className,
}: {
  label: string;
  value: string;
  muted?: boolean;
  strong?: boolean;
  tone?: "neg";
  meter?: { pct: number; tone: "neg" | "brand" };
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="text-[9px] font-semibold uppercase tracking-[0.06em] text-ink-400 leading-none">{label}</div>
      <div
        className={clsx(
          "tnum mt-0.5 leading-tight",
          strong ? "text-[13px] font-semibold" : "text-[12px] font-medium",
          tone === "neg" ? "text-neg" : muted ? "text-ink-500" : "text-ink-900"
        )}
      >
        {value}
      </div>
      {meter && (
        <div className="mt-1 w-14">
          <Meter pct={meter.pct} tone={meter.tone} />
        </div>
      )}
    </div>
  );
}

/** The per-PO price bands behind a material row, shown when its chevron is expanded. */
function PriceBands({ bands, unit }: { bands: MaterialRow["priceBreakdown"]; unit: string }) {
  return (
    <div className="rounded-lg border border-paper-200 bg-paper-100/60 p-3">
      <div className="mb-1.5 text-[9px] font-semibold uppercase tracking-[0.06em] text-ink-400">
        Price breakdown · rate / quantity / value / day received
      </div>
      <table className="w-full">
        <thead>
          <tr>
            <th className="th !text-[10px]">Rate</th>
            <th className="th !text-[10px] text-right">Qty</th>
            <th className="th !text-[10px] text-right">Value</th>
            <th className="th !text-[10px] text-right">Arrived</th>
          </tr>
        </thead>
        <tbody>
          {bands.map((b, i) => (
            <tr key={`${b.rate}-${b.date?.toISOString?.() ?? ""}-${i}`}>
              <td className="td !py-1 !text-[11.5px]">{inrText(b.rateExact, b.rate)}</td>
              <td className="tdn !py-1 !text-[11.5px]">{qty(b.quantity, unit)}</td>
              <td className="tdn !py-1 !text-[11.5px] font-medium">{inrText(b.valueExact, b.value)}</td>
              <td className="tdn !py-1 !text-[11.5px] text-ink-500">{b.date ? shortDate(b.date) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BoqVsActualPanel({
  e,
  canEdit,
  matVarPct,
  labVarPct,
  onAddBoq,
}: {
  e: ProjectEconomics;
  canEdit: boolean;
  matVarPct: number;
  labVarPct: number;
  onAddBoq: () => void;
}) {
  return e.boq.lines === 0 ? (
    <div className="card">
      <EmptyState
        title="No BOQ yet"
        description="Add the bill of quantities to compare material and labour against the tender."
        action={canEdit && <Button onClick={onAddBoq}>Add BOQ line</Button>}
      />
    </div>
  ) : (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <KpiCard
        title="BOQ material allowance"
        value={inrShort(e.boq.supply)}
        subtitle={`${inrShort(e.boq.materialEarned)} earned at ${e.progress}%`}
      />
      <KpiCard
        title="Actual material consumed"
        value={inrShort(e.materialConsumed)}
        subtitle={`against ${inrShort(e.boq.materialEarned)} allowance earned${e.nonBillableCost > 0 ? ` · incl. ${inrShort(e.nonBillableCost)} non-billable` : ""}`}
      />
      <div className="card-pad">
        <div className="label">Material variance</div>
        <div className="mt-2 font-serif text-[30px] leading-none">
          {e.boq.materialVariance == null ? "—" : <Signed v={e.boq.materialVariance} />}
        </div>
        <div className="mt-2 text-[12px] text-ink-500">
          {e.boq.materialVariance == null
            ? "Shown once work is earned"
            : `${matVarPct > 0 ? "+" : ""}${(matVarPct * 100).toFixed(1)}% vs earned allowance · ${matVarPct > 0 ? "over" : "within"} BOQ`}
        </div>
      </div>
      <div className="card-pad">
        <div className="label">Labour vs BOQ allowance</div>
        <div className="mt-2 font-serif text-[30px] leading-none tnum text-ink-900">{inrShort(e.labour)}</div>
        <div className="mt-2 text-[12px] text-ink-500">
          {inrShort(e.boq.labourEarned)} earned of {inrShort(e.boq.install)} total
          {e.boq.labourVariance != null && (
            <>
              {" · "}
              <span className={labVarPct > 0 ? "text-neg" : "text-pos"}>
                {labVarPct > 0 ? "+" : "−"}
                {Math.abs(labVarPct * 100).toFixed(1)}%
              </span>
            </>
          )}
        </div>
      </div>
      <div className="card-pad sm:col-span-2 flex items-center justify-between gap-3">
        <span className="text-[12.5px] text-ink-600">Non-billable cost borne by DIPL</span>
        <span className="tnum text-[13px] font-medium text-ink-900">{inr(e.nonBillableCost)}</span>
      </div>
    </div>
  );
}

function CostEntriesPanel({
  costs,
  showAmounts,
  viewerId,
  canManage,
  onEdit,
  onDelete,
}: {
  costs: Overview["costs"];
  showAmounts: boolean;
  viewerId: string;
  canManage: boolean;
  onEdit: (cost: Overview["costs"][number]) => void;
  onDelete: (cost: Overview["costs"][number]) => Promise<boolean>;
}) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const own = (c: Overview["costs"][number]) => !!viewerId && String(c.createdBy ?? "") === viewerId;
  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              <th className="th">Date</th>
              <th className="th">Type</th>
              <th className="th">Description</th>
              <th className="th text-right">Amount</th>
              {canManage && <th className="th text-right">Action</th>}
            </tr>
          </thead>
          <tbody>
            {costs.length === 0 && (
              <tr>
                <td colSpan={canManage ? 5 : 4} className="px-4 py-10 text-center text-[13px] text-ink-400">
                  No costs booked yet.
                </td>
              </tr>
            )}
            {costs.map((c) => {
              const mine = own(c);
              const manageable = canManage && (showAmounts || mine);
              return (
                <tr key={c._id} className="hover:bg-paper-100/80">
                  <td className="td whitespace-nowrap tnum text-ink-500">{shortDate(c.date)}</td>
                  <td className="td">
                    <Chip tone={COST_TONE[c.type] ?? "slate"}>{c.type}</Chip>
                  </td>
                  <td className="td">{c.description}</td>
                  <td className="tdn font-medium">{showAmounts || mine ? (c.amount != null ? inr(c.amount) : "—") : "—"}</td>
                  {canManage && (
                    <td className="tdn whitespace-nowrap">
                      {manageable ? (
                        confirmingId === c._id ? (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="text-[11px] text-neg">Remove?</span>
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={deletingId === c._id}
                              onClick={async () => {
                                setDeletingId(c._id);
                                const ok = await onDelete(c);
                                setDeletingId(null);
                                if (ok) setConfirmingId(null);
                              }}
                            >
                              {deletingId === c._id ? "…" : "Yes"}
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => setConfirmingId(null)}>
                              No
                            </Button>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <Button variant="ghost" size="sm" onClick={() => onEdit(c)}>
                              <Pencil className="h-3.5 w-3.5" /> Edit
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => setConfirmingId(c._id)}>
                              <Trash2 className="h-3.5 w-3.5" /> Delete
                            </Button>
                          </span>
                        )
                      ) : (
                        "—"
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CostModal({
  open,
  projectId,
  entry,
  onClose,
  onSaved,
}: {
  open: boolean;
  projectId: string;
  entry: Overview["costs"][number] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ type: "labour", description: "", amount: "", date: today });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const openKey = open ? entry?._id ?? "new" : null;
  if (openKey !== openedFor) {
    setOpenedFor(openKey);
    setError("");
    setForm(
      entry
        ? { type: entry.type, description: entry.description, amount: entry.amount != null ? String(entry.amount) : "", date: String(entry.date).slice(0, 10) }
        : { type: "labour", description: "", amount: "", date: today }
    );
  }

  async function save() {
    setSaving(true);
    setError("");
    const res = entry
      ? await apiPatch(`/api/projects/${projectId}/costs/${entry._id}`, { ...form, amount: Number(form.amount) })
      : await apiPost(`/api/projects/${projectId}/costs`, { ...form, amount: Number(form.amount) });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not save");
    onSaved();
  }

  return (
    <Modal open={open} onClose={onClose} title={entry ? "Edit cost entry" : "Record a cost"}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <FormSelect label="Type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
          <option value="labour">Labour</option>
          <option value="transport">Transport</option>
          <option value="overhead">Overhead</option>
          <option value="other">Other</option>
        </FormSelect>
        <FormInput label="Date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <FormInput
          label="Description"
          required
          className="sm:col-span-2"
          placeholder="e.g. Fabrication gang — week 32"
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
        <FormInput
          label="Amount (₹)"
          required
          type="number"
          min={0}
          value={form.amount}
          onChange={(e) => setForm({ ...form, amount: e.target.value })}
        />
      </div>
      {error && <p className="mt-3 text-[13px] text-neg">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? "Saving…" : entry ? "Save changes" : "Record cost"}
        </Button>
      </div>
    </Modal>
  );
}

function ConsumeModal({
  target,
  projectId,
  onClose,
  onSaved,
}: {
  target: MaterialRow | null;
  projectId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [qty, setQty] = useState("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const openKey = target ? `${target.productId}:${target.billingType}` : null;
  if (openKey !== openedFor) {
    setOpenedFor(openKey);
    setQty("");
    setDate(today);
    setNote("");
    setError("");
  }

  async function save() {
    if (!target) return;
    const quantity = Number(qty);
    if (!(quantity > 0)) return setError("Enter a quantity above zero.");
    if (quantity > target.balance) return setError(`Only ${target.balance} ${target.unit} is at site.`);
    setSaving(true);
    setError("");
    const res = await apiPost(`/api/projects/${projectId}/materials/consume`, {
      material: target.productId,
      quantity,
      billingType: target.billingType,
      date,
      note: note.trim() || undefined,
    });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not mark consumed");
    onSaved();
  }

  return (
    <Modal open={!!target} onClose={onClose} title="Mark consumed at site">
      {target && (
        <>
          <p className="text-[13px] font-medium text-ink-900">{target.name}</p>
          <p className="mt-0.5 text-[11.5px] text-ink-400">
            <span className="font-mono">{target.sku}</span>
            {target.size && ` · ${target.size}`} · At site: {qtyDual(target.balance, target.unit, target.name, target.countedUnit, target.countedUnitSize)}
          </p>
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormInput
              label={`Quantity used (${target.unit})`}
              required
              type="number"
              min={0}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
            <FormInput label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            <FormInput label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="sm:col-span-2" placeholder="e.g. Installed on 3rd floor" />
          </div>
          {error && <p className="mt-3 text-[13px] text-neg">{error}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Mark consumed"}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

function BoqModal({ open, projectId, onClose, onSaved }: { open: boolean; projectId: string; onClose: () => void; onSaved: () => void }) {
  const empty = { itemNo: "", section: "", description: "", unit: "Nos", quantity: "", supplyRate: "", installRate: "" };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function save() {
    setSaving(true);
    setError("");
    const res = await apiPost(`/api/projects/${projectId}/boq`, form);
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not save");
    setForm(empty);
    onSaved();
  }

  return (
    <Modal open={open} onClose={onClose} title="Add BOQ line" maxWidth="max-w-2xl">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <FormInput label="Item no" required value={form.itemNo} onChange={set("itemNo")} placeholder="1.1" />
        <FormInput label="Section" value={form.section} onChange={set("section")} placeholder="Hydrant" className="sm:col-span-3" />
        <FormInput label="Description" required value={form.description} onChange={set("description")} className="col-span-2 sm:col-span-4" />
        <FormInput label="Unit" required value={form.unit} onChange={set("unit")} />
        <FormInput label="Quantity" required type="number" min={0} value={form.quantity} onChange={set("quantity")} />
        <FormInput label="Supply rate (₹)" required type="number" min={0} value={form.supplyRate} onChange={set("supplyRate")} />
        <FormInput label="Install rate (₹)" type="number" min={0} value={form.installRate} onChange={set("installRate")} />
      </div>
      {error && <p className="mt-3 text-[13px] text-neg">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Add line"}
        </Button>
      </div>
    </Modal>
  );
}

export default function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const canEdit = usePermission("project.edit");
  const canRequestMaterial = usePermission("purchase_request.create");
  const canTransfer = usePermission("inventory.transfer");
  const canSeeLedger = usePermission("inventory.view");
  const canSeeOrders = usePermission("purchase_order.view");
  const canReceive = usePermission("inventory.receive");
  // Confirming "material arrived" is for the warehouse team or the project in-charge who requests material.
  const canConfirmArrival = canReceive || canRequestMaterial;
  const canAddNonBillable = usePermission("inventory.issue");
  const canRaiseTicket = usePermission("service.create");
  const userRole = useUserRole();
  const viewerId = useUserId();
  const isProjectManager = userRole === "PROJECT_MANAGER";
  // Marking consumed at site: the assigned Project Manager, or stock users with inventory.issue.
  const canConsume = isProjectManager || canAddNonBillable;
  // On a phone a Project Manager gets this same page with only the essentials showing; the rest is a tap away.
  const lean = isProjectManager;
  const leanHide = lean && "max-sm:hidden";
  const canDownload = canDownloadReports(userRole, usePermissions());
  const canSeeTasks = usePermission("task.view");
  // The BOQ and expected quantities set the limit a Project Manager's requests are checked against.
  const canEditBoq = canEdit && !isProjectManager;
  const canDeleteProject = usePermission("project.delete") && (userRole === "ADMIN" || userRole === "TEAM");
  const [d, setD] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [modal, setModal] = useState<"edit" | "cost" | "boq" | "requirement" | null>(null);
  const [editingCost, setEditingCost] = useState<Overview["costs"][number] | null>(null);
  const [consumeTarget, setConsumeTarget] = useState<MaterialRow | null>(null);
  const [raisingTicket, setRaisingTicket] = useState(false);
  const [showMovements, setShowMovements] = useState(false);
  const [showBoq, setShowBoq] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileDialog, setMobileDialog] = useState<"download" | "boq" | "cost" | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const [materialMenuOpen, setMaterialMenuOpen] = useState(false);
  const materialMenuRef = useRef<HTMLDivElement>(null);
  const [ticketDesc, setTicketDesc] = useState("");
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketError, setTicketError] = useState("");
  const [expandedMaterials, setExpandedMaterials] = useState<Set<string>>(new Set());
  const [nonBillableOpen, setNonBillableOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);

  function toggleMaterial(key: string) {
    setExpandedMaterials((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function raiseTicket() {
    if (!d || !ticketDesc.trim()) return setTicketError("Describe the problem.");
    setTicketBusy(true);
    setTicketError("");
    const res = await apiPost("/api/service-requests", {
      serviceId: `TKT-${Date.now()}`,
      customer: d.project.customer?._id,
      complaint: ticketDesc.trim(),
      priority: "medium",
      notes: `Raised from project ${d.project.projectId} — ${d.project.name}`,
    });
    setTicketBusy(false);
    if (res.success === false) return setTicketError(res.error?.message ?? "Could not raise the ticket.");
    setRaisingTicket(false);
    setTicketDesc("");
  }

  // Bumped on every reload so the request panels refresh along with the page.
  const [requestsKey, setRequestsKey] = useState(0);

  const load = useCallback(() => {
    apiFetch(`/api/projects/${id}/overview`).then((j) => {
      setRequestsKey((k) => k + 1);
      return j.success ? setD(j.data) : setError(j.error?.code === "NOT_FOUND" ? "notfound" : j.error?.message ?? "Could not load");
    });
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  async function deleteCost(cost: Overview["costs"][number]): Promise<boolean> {
    const res = await apiDelete(`/api/projects/${id}/costs/${cost._id}`);
    if (res.success === false) {
      setError(res.error?.message ?? "Could not remove the cost");
      return false;
    }
    load();
    return true;
  }

  useEffect(() => {
    if (!mobileMenuOpen) return;
    function onClick(e: MouseEvent) {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) setMobileMenuOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (!materialMenuOpen) return;
    function onClick(e: MouseEvent) {
      if (materialMenuRef.current && !materialMenuRef.current.contains(e.target as Node)) setMaterialMenuOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [materialMenuOpen]);

  function downloadReport(format: "pdf" | "excel" | "grn") {
    const a = document.createElement("a");
    a.href = `/api/projects/${id}/report/${format}`;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setMobileDialog(null);
  }

  const boqSections = useMemo(() => {
    const map = new Map<string, Overview["boq"]>();
    for (const b of d?.boq ?? []) {
      const k = b.section || "General";
      map.set(k, [...(map.get(k) ?? []), b]);
    }
    return [...map.entries()];
  }, [d]);

  // Expected materials from the Material catalogue — the only ones that can
  // actually be dispatched out of inventory (the Requirement dialog now sends
  // straight to Dispatch, not Raise PO).
  const requirementMaterials: RequirementMaterial[] = useMemo(
    () =>
      (d?.materials ?? [])
        .filter((m) => m.source === "material")
        .map((m) => ({
          productId: m.productId,
          sku: m.sku,
          name: m.name,
          unit: m.unit,
          rate: m.rate,
          category: m.category,
          size: m.size,
          billingType: m.billingType === "non-billable" ? "non-billable" : "billable",
        })),
    [d]
  );

  if (error === "notfound")
    return (
      <div className="card">
        <EmptyState
          title="Project not found"
          description="It may have been removed."
          action={
            <Link href="/projects" className="btn-ghost">
              Back to projects
            </Link>
          }
        />
      </div>
    );
  if (error) return <div className="card-pad text-[13px] text-neg">{error}</div>;
  if (!d) return <LoadingState />;

  const { project: p, economics: e } = d;
  // The server sends a Project Manager no amounts at all: no rates, values, costs or totals.
  const showMoney = !isProjectManager && e.earned !== undefined;
  const closeAndReload = () => {
    setModal(null);
    load();
  };
  const billableMaterials = d.materials.filter((m) => m.billingType !== "non-billable");
  const freeMaterials = d.materials.filter((m) => m.billingType === "non-billable");
  const spendTitle = "BOQ vs actual";
  const boqTotal = e.boq.supply + e.boq.install;
  const matVarPct = e.boq.materialEarned ? (e.boq.materialVariance ?? 0) / e.boq.materialEarned : 0;
  const labVarPct = e.boq.labourEarned ? (e.boq.labourVariance ?? 0) / e.boq.labourEarned : 0;

  return (
    <div className={lean ? "space-y-6 sm:space-y-10" : "space-y-10"}>
      <div>
        <Link href="/projects" className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 hover:text-ink-900">
          <ArrowLeft className="h-3.5 w-3.5" /> All projects
        </Link>
        <div className="mt-3 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-5">
          <div className="min-w-0">
            <div className="kicker">
              <span className="font-mono normal-case tracking-normal">{p.projectId}</span>
              {p.customer && ` · ${p.customer.companyName}`}
            </div>
            <div className="flex flex-wrap items-center gap-3 mt-1">
              <h1 className="font-serif text-[32px] sm:text-[40px] leading-[1.08] tracking-tight text-ink-900">{p.name}</h1>
              <StatusBadge status={p.status} />
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-500">
              {p.location && <span>{p.location}</span>}
              {p.projectType && <span className={clsx(leanHide)}>{p.projectType}</span>}
              {p.projectManager && <span className={clsx(leanHide)}>PM · {p.projectManager.name}</span>}
              {p.projectEngineer && <span className={clsx(leanHide)}>Engineer · {p.projectEngineer.name}</span>}
              {p.expectedCompletionDate && <span>Due {shortDate(p.expectedCompletionDate)}</span>}
            </div>
          </div>
          <div className={clsx("gap-2 shrink-0", lean ? "grid grid-cols-2 sm:flex sm:flex-wrap" : "flex flex-wrap")}>
            {lean && canConfirmArrival && (
              <div className="contents sm:hidden">
                <MaterialArrivedButton projectId={id} refreshKey={requestsKey} prominent onArrived={load} />
              </div>
            )}
            {lean && canRequestMaterial && (
              <Button className="col-span-2 !py-3 sm:hidden" onClick={() => setModal("requirement")}>
                <Plus className="h-4 w-4" /> Requirement
              </Button>
            )}
            <div className={clsx("relative sm:hidden", lean && "order-last")} ref={mobileMenuRef}>
              <Button variant="secondary" className={lean ? "w-full !py-3" : undefined} onClick={() => setMobileMenuOpen((o) => !o)}>
                <ListChecks className="h-4 w-4" /> {lean ? "More" : "View"} <ChevronDown className="h-3.5 w-3.5" />
              </Button>
              {mobileMenuOpen && (
                <div className={clsx("absolute z-30 mt-2 w-56 card shadow-lift divide-y divide-paper-200 overflow-hidden", lean ? "right-0" : "left-0")}>
                  {canDownload && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileDialog("download");
                        setMobileMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                    >
                      <Download className="h-4 w-4 text-ink-400 shrink-0" /> Download report
                    </button>
                  )}
                  {showMoney && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileDialog("boq");
                        setMobileMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                    >
                      <ListChecks className="h-4 w-4 text-ink-400 shrink-0" /> {spendTitle}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMobileDialog("cost");
                      setMobileMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                  >
                    <Receipt className="h-4 w-4 text-ink-400 shrink-0" /> Cost entries
                  </button>
                  {lean && canTransfer && (
                    <button
                      type="button"
                      onClick={() => {
                        setTransferOpen(true);
                        setMobileMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                    >
                      <Shuffle className="h-4 w-4 text-ink-400 shrink-0" /> Transfer material
                    </button>
                  )}
                  {lean && canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setModal("edit");
                        setMobileMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                    >
                      <Pencil className="h-4 w-4 text-ink-400 shrink-0" /> Edit project
                    </button>
                  )}
                </div>
              )}
            </div>
            {canDownload && (
              <div className="hidden sm:block">
                <DownloadReportButton projectId={id} />
              </div>
            )}
            {canEdit && (
              <>
                <Button variant="secondary" className={lean ? "max-sm:!py-3" : undefined} onClick={() => {
                  setEditingCost(null);
                  setModal("cost");
                }}>
                  <Receipt className="h-4 w-4" /> Record cost
                </Button>
                <Button className={clsx(leanHide)} onClick={() => setModal("edit")}>
                  <Pencil className="h-4 w-4" /> Edit project
                </Button>
              </>
            )}
            {canDeleteProject && (
              <DeleteButton endpoint={`/api/projects/${id}`} label={p.name} redirectTo="/projects" />
            )}
          </div>
        </div>
        <div className="mt-5 card-pad flex items-center gap-4">
          <span className="label shrink-0">Completion</span>
          <Meter pct={e.progress} tone={e.progress >= 100 ? "pos" : "brand"} />
          <span className="tnum font-serif text-[22px] leading-none text-ink-900 w-14 text-right">{e.progress}%</span>
        </div>
      </div>

      <RecentChanges key={id} projectId={id} refreshKey={requestsKey} />

      {showMoney && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
          <section className="lg:col-span-2">
            <SectionHeader
              title="Live profit & loss"
              description="Revenue recognised at today's completion, less cost actually incurred."
            />
            <div className="card px-5 divide-y divide-paper-200">
              <PnlRow label="Revenue earned to date" value={e.earned} />
              <PnlRow label="Less: material consumed" value={e.materialConsumed} minus />
              <PnlRow label="Less: labour" value={e.labour} minus />
              <PnlRow label="Less: other costs" value={e.other} minus />
              <div className="pb-4">
                <PnlRow label="Live contribution" value={e.contribution} strong />
                <div className="text-right text-[12px] text-ink-500 -mt-1">
                  {e.margin != null ? `${(e.margin * 100).toFixed(1)}% margin on earned revenue` : "No revenue earned yet"}
                </div>
              </div>
            </div>
          </section>

          <section className="hidden sm:block lg:col-span-3">
            <SectionHeader
              title={spendTitle}
              description="Spend measured against the tender allowance earned so far."
            />
            <BoqVsActualPanel e={e} canEdit={canEditBoq} matVarPct={matVarPct} labVarPct={labVarPct} onAddBoq={() => setModal("boq")} />
          </section>
        </div>
      )}

      <BoqApprovals projectId={id} refreshKey={requestsKey} onDecided={load} />
      <PendingMaterials projectId={id} refreshKey={requestsKey} />

      <section>
        <SectionHeader
          brief={lean}
          title="Material position"
          description="Expected is what the job was planned to need. Billable and non-billable materials are shown as separate records."
          actions={
            <div className={clsx("flex flex-wrap items-center gap-2 sm:gap-3", leanHide)}>
              {/* Mobile: Expected materials / Requirement / Stock ledger collapse into one dropdown. */}
              <div className="relative sm:hidden" ref={materialMenuRef}>
                <Button variant="secondary" size="sm" onClick={() => setMaterialMenuOpen((o) => !o)}>
                  <PackageSearch className="h-3.5 w-3.5" /> Materials <ChevronDown className="h-3.5 w-3.5" />
                </Button>
                {materialMenuOpen && (
                  <div className="absolute left-0 z-30 mt-2 w-52 card shadow-lift divide-y divide-paper-200 overflow-hidden">
                    {canEditBoq && (
                      <button
                        type="button"
                        onClick={() => {
                          setModal("edit");
                          setMaterialMenuOpen(false);
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                      >
                        <PackageSearch className="h-4 w-4 text-ink-400 shrink-0" /> Expected materials
                      </button>
                    )}
                    {canRequestMaterial && (
                      <button
                        type="button"
                        onClick={() => {
                          setModal("requirement");
                          setMaterialMenuOpen(false);
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                      >
                        <Plus className="h-4 w-4 text-ink-400 shrink-0" /> Requirement
                      </button>
                    )}
                    {canTransfer && (
                      <button
                        type="button"
                        onClick={() => {
                          setTransferOpen(true);
                          setMaterialMenuOpen(false);
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                      >
                        <Shuffle className="h-4 w-4 text-ink-400 shrink-0" /> Transfer material
                      </button>
                    )}
                    {canSeeLedger && (
                      <Link
                        href={`/inventory/stock-movements?project=${id}`}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-ink-800 hover:bg-paper-100"
                      >
                        <ArrowUpRight className="h-4 w-4 text-ink-400 shrink-0" /> Stock ledger
                      </Link>
                    )}
                  </div>
                )}
              </div>

              {/* Tablet/desktop: same actions shown inline, unchanged. */}
              {canEditBoq && (
                <Button variant="secondary" size="sm" className="hidden sm:inline-flex" onClick={() => setModal("edit")}>
                  <PackageSearch className="h-3.5 w-3.5" /> Expected materials
                </Button>
              )}
              {canRequestMaterial && (
                <Button variant="secondary" size="sm" className="hidden sm:inline-flex" onClick={() => setModal("requirement")}>
                  <Plus className="h-3.5 w-3.5" /> Requirement
                </Button>
              )}
              {canConfirmArrival && <MaterialArrivedButton projectId={id} refreshKey={requestsKey} onArrived={load} />}
              {canTransfer && (
                <Button variant="secondary" size="sm" className="hidden sm:inline-flex" onClick={() => setTransferOpen(true)}>
                  <Shuffle className="h-3.5 w-3.5" /> Transfer material
                </Button>
              )}
              {canSeeLedger && (
                <Link
                  href={`/inventory/stock-movements?project=${id}`}
                  className="hidden sm:inline-flex link text-[12.5px] items-center gap-1"
                >
                  Stock ledger <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>
          }
        />
        {billableMaterials.length === 0 ? (
          <div className="card px-4 py-12 text-center text-[13px] text-ink-400 sm:hidden">No expected or billable materials yet.</div>
        ) : (
          <div className="sm:hidden space-y-2">
            {billableMaterials.map((m) => {
              const open = expandedMaterials.has(m.productId);
              return (
                <div key={m.productId} className="card p-3">
                  <div className="flex items-start gap-2">
                    {!lean && m.priceBreakdown.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleMaterial(m.productId)}
                        aria-expanded={open}
                        aria-label={`${open ? "Hide" : "Show"} price breakdown for ${m.name}`}
                        className="mt-0.5 rounded p-0.5 text-ink-400 hover:bg-paper-100 hover:text-ink-900"
                      >
                        <ChevronDown className={clsx("h-4 w-4 transition-transform", open && "rotate-180")} />
                      </button>
                    )}
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-ink-900 leading-tight">{m.name}</div>
                      <div className="text-[10.5px] text-ink-400 leading-tight">
                        <span className="font-mono">{m.sku}</span>
                        {m.size && ` · ${m.size}`}
                        {m.category && ` · ${m.category}`}
                      </div>
                    </div>
                  </div>
                  <div className={clsx("mt-2 grid gap-x-3 gap-y-2", lean ? "grid-cols-3" : "grid-cols-2")}>
                    {!lean && <MaterialStat label="Rate" value={rateDisplay(m)} muted />}
                    <MaterialStat
                      label="Expected"
                      value={m.planned ? qtyDual(m.planned, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}
                      meter={m.planned ? { pct: (m.allocated / m.planned) * 100, tone: m.allocated > m.planned ? "neg" : "brand" } : undefined}
                    />
                    <MaterialStat
                      label="Allocated"
                      value={m.allocated ? qtyDual(m.allocated, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}
                      tone={m.planned > 0 && m.allocated > m.planned ? "neg" : undefined}
                    />
                    {!lean && <MaterialStat label="Consumed" value={qtyDual(m.consumed, m.unit, m.name, m.countedUnit, m.countedUnitSize)} />}
                    {!lean && <MaterialStat label="Returned" value={m.returned ? qtyDual(m.returned, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"} muted />}
                    <MaterialStat label="At site" value={m.balance ? qtyDual(m.balance, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"} strong />
                    {(!lean || open) && (
                      <>
                        {lean && <MaterialStat label="Consumed" value={qtyDual(m.consumed, m.unit, m.name, m.countedUnit, m.countedUnitSize)} />}
                                                {lean && <MaterialStat label="Returned" value={m.returned ? qtyDual(m.returned, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"} muted />}
                        {showMoney && <MaterialStat label="Value" value={m.balanceValue ? inrText(m.balanceValueExact, m.balanceValue) : "—"} strong className="col-span-2" />}
                        <MaterialStat
                          label="Arrived"
                          value={m.arrivalDates.length ? m.arrivalDates.map((d) => shortDate(d)).join(", ") : "—"}
                          muted
                          className="col-span-2"
                        />
                      </>
                    )}
                  </div>
                  {showMoney && open && m.priceBreakdown.length > 0 && (
                    <div className="mt-3">
                      <PriceBands bands={m.priceBreakdown} unit={m.unit} />
                    </div>
                  )}
                  {canConsume && m.source === "material" && m.balance > 0 && (
                    <Button variant="secondary" size="sm" className="mt-2 w-full" onClick={() => setConsumeTarget(m)}>
                      Mark consumed
                    </Button>
                  )}
                  {lean && (
                    <button
                      type="button"
                      onClick={() => toggleMaterial(m.productId)}
                      aria-expanded={open}
                      className="-mb-1.5 mt-1 flex min-h-10 w-full items-center gap-1 text-[12.5px] text-ink-500"
                    >
                      {open ? "Less" : "More details"}
                      <ChevronDown className={clsx("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
                    </button>
                  )}
                </div>
              );
            })}
            <div className={clsx("card p-3 grid grid-cols-2 gap-x-2.5 gap-y-2", lean && "hidden")}>
              <MaterialStat label="Total contract value" value={inr(billableMaterials.reduce((s, m) => s + m.planned * m.rate, 0))} muted />
              <MaterialStat label="Allocated" value={inr(e.materialAllocated)} strong />
              <MaterialStat label="Consumed" value={inr(e.materialConsumed)} strong />
              <MaterialStat label="Returned" value={inr(e.materialReturned)} strong />
              <MaterialStat label="Balance at site" value={inr(e.atSite)} strong className="col-span-2" />
            </div>
          </div>
        )}

        <div className="card overflow-hidden hidden sm:block">
          <div className="overflow-auto max-h-[70vh]">
            <table className="w-full">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className="th">Material</th>
                  {showMoney && <th className="th text-right">Rate</th>}
                  <th className="th text-right">Expected</th>
                  <th className="th text-right">Allocated</th>
                  <th className="th text-right">Consumed</th>
                  <th className="th text-right">Returned</th>
                  <th className="th text-right">Balance at site</th>
                  {showMoney && <th className="th text-right">Balance value</th>}
                  <th className="th text-right">Arrived</th>
                  {canConsume && <th className="th text-right">Action</th>}
                </tr>
              </thead>
              <tbody>
                {billableMaterials.length === 0 && (
                  <tr>
                    <td colSpan={(showMoney ? 9 : 7) + (canConsume ? 1 : 0)} className="px-4 py-12 text-center text-[13px] text-ink-400">
                      No expected or billable materials yet.
                    </td>
                  </tr>
                )}
                {billableMaterials.map((m) => {
                  const open = expandedMaterials.has(m.productId);
                  return (
                    <Fragment key={m.productId}>
                      <tr className="hover:bg-paper-100/80">
                        <td className="td">
                          <div className="flex items-start gap-1.5">
                            {showMoney && m.priceBreakdown.length > 0 && (
                              <button
                                type="button"
                                onClick={() => toggleMaterial(m.productId)}
                                aria-expanded={open}
                                aria-label={`${open ? "Hide" : "Show"} price breakdown for ${m.name}`}
                                className="mt-0.5 rounded p-0.5 text-ink-400 hover:bg-paper-200 hover:text-ink-900"
                              >
                                <ChevronDown className={clsx("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
                              </button>
                            )}
                            <div className="min-w-0">
                              <div className="font-medium text-ink-900">{m.name}</div>
                              <div className="text-[11px] text-ink-400">
                                <span className="font-mono">{m.sku}</span>
                                {m.size && ` · ${m.size}`}
                                {m.category && ` · ${m.category}`}
                              </div>
                            </div>
                          </div>
                        </td>
                        {showMoney && <td className="tdn text-ink-500">{rateDisplay(m)}</td>}
                        <td className="tdn">
                          {m.planned ? (
                            <>
                              {qtyDual(m.planned, m.unit, m.name, m.countedUnit, m.countedUnitSize)}
                              <div className="mt-1 ml-auto w-20">
                                <Meter pct={(m.allocated / m.planned) * 100} tone={m.allocated > m.planned ? "neg" : "brand"} />
                              </div>
                            </>
                          ) : (
                            <span className="text-ink-400">—</span>
                          )}
                        </td>
                        <td className={clsx("tdn", m.planned > 0 && m.allocated > m.planned && "text-neg font-semibold")}>
                          {m.allocated ? qtyDual(m.allocated, m.unit, m.name, m.countedUnit, m.countedUnitSize) : <span className="text-ink-400">—</span>}
                        </td>
                        <td className="tdn">{qtyDual(m.consumed, m.unit, m.name, m.countedUnit, m.countedUnitSize)}</td>
                        <td className="tdn text-ink-500">{m.returned ? qtyDual(m.returned, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}</td>
                        <td className="tdn font-medium">{m.balance ? qtyDual(m.balance, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}</td>
                        {showMoney && <td className="tdn font-semibold">{m.balanceValue ? inrText(m.balanceValueExact, m.balanceValue) : "—"}</td>}
                        <td className="tdn text-ink-500">
                          {m.arrivalDates.length ? m.arrivalDates.map((d) => shortDate(d)).join(", ") : "—"}
                        </td>
                        {canConsume && (
                          <td className="tdn">
                            {m.source === "material" && m.balance > 0 ? (
                              <Button variant="ghost" size="sm" onClick={() => setConsumeTarget(m)}>
                                Mark consumed
                              </Button>
                            ) : (
                              "—"
                            )}
                          </td>
                        )}
                      </tr>
                      {showMoney && open && m.priceBreakdown.length > 0 && (
                        <tr>
                          <td colSpan={(showMoney ? 9 : 7) + (canConsume ? 1 : 0)} className="bg-paper-100/40 px-4 py-3">
                            <PriceBands bands={m.priceBreakdown} unit={m.unit} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              {showMoney && billableMaterials.length > 0 && (
                <tfoot>
                  <tr>
                    <td className="td font-semibold" colSpan={2}>
                      Total
                    </td>
                    <td className="tdn font-semibold text-ink-500">
                      {inr(billableMaterials.reduce((s, m) => s + m.planned * m.rate, 0))}
                    </td>
                    <td className="tdn font-semibold">{inrPaise(e.materialAllocated)}</td>
                    <td className="tdn font-semibold">{inrPaise(e.materialConsumed)}</td>
                    <td className="tdn font-semibold">{inrPaise(e.materialReturned)}</td>
                    <td className="tdn" />
                    <td className="tdn font-semibold">{inrPaise(e.atSite)}</td>
                    <td className="tdn" />
                    {canConsume && <td className="tdn" />}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
        {(freeMaterials.length > 0 || canAddNonBillable) && (
          <div className="mt-5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13px] font-semibold text-ink-900">Non-billable materials</h3>
              {canAddNonBillable && (
                <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setNonBillableOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> Add non-billable issue
                </Button>
              )}
            </div>
            <div className="sm:hidden space-y-2">
              {freeMaterials.map((m) => (
                <div key={`free-${m.productId}`} className="card p-3">
                  <div className="text-[13.5px] font-medium text-ink-900 leading-tight">{m.name}</div>
                  <div className="text-[10.5px] text-ink-400 font-mono">
                    {m.sku}
                    {m.size && ` · ${m.size}`}
                    {sourceLabels(m) && ` · ${sourceLabels(m)}`}
                    {m.references.length > 0 && ` · ${m.references.join(", ")}`}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
                    <MaterialStat label="Allocated" value={m.allocated ? qtyDual(m.allocated, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"} />
                    <MaterialStat label="Consumed" value={qtyDual(m.consumed, m.unit, m.name, m.countedUnit, m.countedUnitSize)} />
                    {showMoney && <MaterialStat label="Cost rate" value={rateDisplay(m)} muted />}
                    {showMoney && <MaterialStat label="Cost value" value={inrText(bandValueText(m))} strong />}
                    <MaterialStat
                      label="Arrived"
                      value={m.arrivalDates.length ? m.arrivalDates.map((d) => shortDate(d)).join(", ") : "—"}
                      muted
                      className="col-span-2"
                    />
                  </div>
                  {canConsume && m.source === "material" && m.balance > 0 && (
                    <Button variant="secondary" size="sm" className="mt-2 w-full" onClick={() => setConsumeTarget(m)}>
                      Mark consumed
                    </Button>
                  )}
                </div>
              ))}
            </div>
            <div className="card overflow-hidden hidden sm:block">
              <div className="overflow-auto max-h-[70vh]">
                <table className="w-full">
                  <thead className="sticky top-0 z-10">
                    <tr>
                      <th className="th">Material</th>
                      <th className="th text-right">Allocated</th>
                      <th className="th text-right">Consumed</th>
                      {showMoney && <th className="th text-right">Cost rate</th>}
                      {showMoney && <th className="th text-right">Cost value</th>}
                      <th className="th">Source</th>
                      <th className="th">Reference</th>
                      <th className="th text-right">Arrived</th>
                      {canConsume && <th className="th text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {freeMaterials.map((m) => (
                      <tr key={`free-${m.productId}`} className="hover:bg-paper-100/80">
                        <td className="td">
                          <div className="font-medium text-ink-900">{m.name}</div>
                          <div className="text-[11px] text-ink-400">
                            <span className="font-mono">{m.sku}</span>
                            {m.size && ` · ${m.size}`}
                            {m.category && ` · ${m.category}`}
                          </div>
                        </td>
                        <td className="tdn">{m.allocated ? qtyDual(m.allocated, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}</td>
                        <td className="tdn">{qtyDual(m.consumed, m.unit, m.name, m.countedUnit, m.countedUnitSize)}</td>
                        {showMoney && <td className="tdn text-ink-500">{rateDisplay(m)}</td>}
                        {showMoney && <td className="tdn font-medium">{inrText(bandValueText(m))}</td>}
                        <td className="td text-[11px] text-ink-500">
                          {sourceLabels(m) || "—"}
                          {m.vendors.length > 0 && <div className="text-ink-400">{m.vendors.join(", ")}</div>}
                        </td>
                        <td className="td text-[11px] text-ink-400">{m.references.join(", ") || "—"}</td>
                        <td className="tdn text-[11px] text-ink-500">
                          {m.arrivalDates.length ? m.arrivalDates.map((d) => shortDate(d)).join(", ") : "—"}
                        </td>
                        {canConsume && (
                          <td className="tdn">
                            {m.source === "material" && m.balance > 0 ? (
                              <Button variant="ghost" size="sm" onClick={() => setConsumeTarget(m)}>
                                Mark consumed
                              </Button>
                            ) : (
                              "—"
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td className="td font-semibold">Total</td>
                      <td className="tdn font-semibold">{qty(freeMaterials.reduce((s, m) => s + m.allocated, 0))}</td>
                      <td className="tdn font-semibold">{qty(freeMaterials.reduce((s, m) => s + m.consumed, 0))}</td>
                      {showMoney && <td className="tdn" />}
                      {showMoney && <td className="tdn font-semibold">{inrText(sumTexts(freeMaterials.map(bandValueText)))}</td>}
                      <td className="td" />
                      <td className="td" />
                      <td className="tdn" />
                      {canConsume && <td className="tdn" />}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className={clsx(e.boq.lines === 0 && leanHide)}>
        <SectionHeader
          brief={lean}
          title="BOQ — bill of quantities"
          description={
            e.boq.lines
              ? `${e.boq.lines} line items across ${boqSections.length} section${boqSections.length === 1 ? "" : "s"}${showMoney ? ` · total BOQ value ${inr(boqTotal)}` : ""}`
              : "No BOQ lines yet."
          }
          actions={
            canEditBoq ? (
              <Button variant="secondary" size="sm" onClick={() => setModal("boq")}>
                <Plus className="h-3.5 w-3.5" /> Add line
              </Button>
            ) : (
              lean && (
                <button
                  type="button"
                  className="sm:hidden link text-[12.5px] inline-flex items-center gap-1"
                  aria-expanded={showBoq}
                  onClick={() => setShowBoq((v) => !v)}
                >
                  {showBoq ? "Hide" : "Show"} items
                  <ChevronDown className={clsx("h-3.5 w-3.5 transition-transform", showBoq && "rotate-180")} />
                </button>
              )
            )
          }
        />
        {e.boq.lines > 0 && (
          <div className={clsx("card overflow-hidden", !showBoq && leanHide)}>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Item</th>
                    <th className="th">Description</th>
                    <th className="th">Unit</th>
                    <th className="th text-right">Qty</th>
                    {showMoney && (
                      <>
                        <th className="th text-right">Supply rate</th>
                        <th className="th text-right">Install rate</th>
                        <th className="th text-right">Amount</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {boqSections.map(([section, lines]) => (
                    <SectionRows key={section} section={section} lines={lines} showRates={showMoney} />
                  ))}
                </tbody>
                {showMoney && (
                  <tfoot>
                    <tr>
                      <td className="td font-semibold" colSpan={6}>
                        Total BOQ value
                      </td>
                      <td className="tdn font-semibold">{inr(boqTotal)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        )}
      </section>

      {canSeeOrders && <ProjectPurchaseOrders projectId={id} />}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="hidden sm:block">
          <SectionHeader
            title="Cost entries"
            description="Labour, transport and overhead booked against this project."
            actions={
              canEdit && (
                <Button variant="secondary" size="sm" onClick={() => {
                  setEditingCost(null);
                  setModal("cost");
                }}>
                  <Plus className="h-3.5 w-3.5" /> Record
                </Button>
              )
            }
          />
          <CostEntriesPanel
            costs={d.costs}
            showAmounts={showMoney}
            viewerId={viewerId}
            canManage={canEdit}
            onEdit={(c) => {
              setEditingCost(c);
              setModal("cost");
            }}
            onDelete={deleteCost}
          />
        </section>

        <section className={clsx(d.transactions.length === 0 && leanHide)}>
          <SectionHeader
            brief={lean}
            title="Recent movements"
            description="Latest stock movements recorded against this project."
            actions={
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  className="sm:hidden link text-[12.5px] inline-flex items-center gap-1"
                  aria-expanded={showMovements}
                  onClick={() => setShowMovements((v) => !v)}
                >
                  {showMovements ? "Hide" : "Show"} movements
                  <ChevronDown className={clsx("h-3.5 w-3.5 transition-transform", showMovements && "rotate-180")} />
                </button>
                {canSeeLedger && (
                  <Link href={`/inventory/stock-movements?project=${id}`} className="link text-[12.5px] inline-flex items-center gap-1">
                    Full ledger <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                )}
              </div>
            }
          />
          <div className={clsx("card overflow-hidden", !showMovements && "hidden sm:block")}>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Date</th>
                    <th className="th">Movement</th>
                    <th className="th">Material</th>
                    <th className="th text-right">Qty</th>
                    {showMoney && <th className="th text-right">Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {d.transactions.length === 0 && (
                    <tr>
                      <td colSpan={showMoney ? 5 : 4} className="px-4 py-10 text-center text-[13px] text-ink-400">
                        No movements yet.
                      </td>
                    </tr>
                  )}
                  {d.transactions.map((t) => {
                    const m = MOVE_LABEL[t.type];
                    return (
                      <tr key={t._id} className="hover:bg-paper-100/80">
                        <td className="td whitespace-nowrap tnum text-ink-500">{shortDate(t.createdAt)}</td>
                        <td className="td">{m ? <Chip tone={m.tone}>{m.label}</Chip> : t.type}</td>
                        <td className="td">
                          <div className="font-mono text-[11.5px] text-ink-700">{t.product?.sku}</div>
                          <div className="text-[11.5px] text-ink-500 truncate max-w-[220px]">{t.product?.name}</div>
                          {t.notes && <div className="text-[11px] text-ink-400 italic truncate max-w-[220px]">{t.notes}</div>}
                        </td>
                        <td className="tdn">{t.pieces ? rowQty(t, t.product?.unit) : qtyDual(t.quantity, t.product?.unit, t.product?.name, t.product?.countedUnit, t.product?.countedUnitSize)}</td>
                        {showMoney && <td className="tdn">{inr(t.quantity * (t.product?.purchasePrice ?? 0))}</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className={clsx(d.sites.length === 0 && leanHide)}>
          <SectionHeader
            brief={lean}
            title="Sites"
            description="Buildings and locations under this project."
            actions={
              <div className="flex items-center gap-3">
                {canRaiseTicket && (
                  <Button size="sm" variant="secondary" onClick={() => setRaisingTicket(true)}>
                    Raise ticket
                  </Button>
                )}
                <Link href="/sites" className="link text-[12.5px] inline-flex items-center gap-1">
                  All sites <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            }
          />
          <div className="card divide-y divide-paper-200">
            {d.sites.length === 0 && <div className="px-5 py-8 text-[13px] text-ink-400">No sites linked.</div>}
            {d.sites.map((s) => (
              <div key={s._id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-ink-900 truncate">{s.name}</div>
                  <div className="text-[11.5px] text-ink-400">
                    <span className="font-mono">{s.siteId}</span>
                    {s.city && ` · ${s.city}`}
                  </div>
                </div>
                <StatusBadge status={s.status} />
              </div>
            ))}
          </div>
        </section>
        <section className={clsx(d.tasks.length === 0 && leanHide)}>
          <SectionHeader
            brief={lean}
            title="Open tasks"
            description="Work still to do on this project."
            actions={
              canSeeTasks && (
                <Link href="/tasks" className="link text-[12.5px] inline-flex items-center gap-1">
                  All tasks <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              )
            }
          />
          <div className="card divide-y divide-paper-200">
            {d.tasks.length === 0 && <div className="px-5 py-8 text-[13px] text-ink-400">No open tasks.</div>}
            {d.tasks.map((t) => {
              const overdue = t.dueDate && new Date(t.dueDate) < new Date();
              return (
                <div key={t._id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-ink-900 truncate">{t.title}</div>
                    {t.dueDate && (
                      <div className={clsx("text-[11.5px]", overdue ? "text-neg" : "text-ink-400")}>
                        {overdue ? "Overdue · was due " : "Due "}
                        {shortDate(t.dueDate)}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-1.5 shrink-0">
                    <StatusBadge status={t.priority} />
                    <StatusBadge status={t.status} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      <Modal open={mobileDialog === "download"} onClose={() => setMobileDialog(null)} title="Download report">
        <div className="-mx-5 -mb-5 divide-y divide-paper-200">
          <button
            type="button"
            onClick={() => downloadReport("pdf")}
            className="flex w-full items-center gap-2.5 px-5 py-3.5 text-left text-[13.5px] text-ink-800 hover:bg-paper-100"
          >
            <FileText className="h-4 w-4 text-ink-400 shrink-0" /> Download as PDF
          </button>
          <button
            type="button"
            onClick={() => downloadReport("excel")}
            className="flex w-full items-center gap-2.5 px-5 py-3.5 text-left text-[13.5px] text-ink-800 hover:bg-paper-100"
          >
            <FileSpreadsheet className="h-4 w-4 text-ink-400 shrink-0" /> Download as Excel
          </button>
          <button
            type="button"
            onClick={() => downloadReport("grn")}
            className="flex w-full items-center gap-2.5 px-5 py-3.5 text-left text-[13.5px] text-ink-800 hover:bg-paper-100"
          >
            <ClipboardCheck className="h-4 w-4 text-ink-400 shrink-0" /> Download GRN
          </button>
        </div>
      </Modal>
      {showMoney && (
        <Modal open={mobileDialog === "boq"} onClose={() => setMobileDialog(null)} title={spendTitle} maxWidth="max-w-xl">
          <BoqVsActualPanel
            e={e}
            canEdit={canEditBoq}
            matVarPct={matVarPct}
            labVarPct={labVarPct}
            onAddBoq={() => {
              setMobileDialog(null);
              setModal("boq");
            }}
          />
        </Modal>
      )}
      <Modal open={mobileDialog === "cost"} onClose={() => setMobileDialog(null)} title="Cost entries" maxWidth="max-w-xl">
        <CostEntriesPanel
            costs={d.costs}
            showAmounts={showMoney}
            viewerId={viewerId}
            canManage={canEdit}
            onEdit={(c) => {
              setEditingCost(c);
              setModal("cost");
            }}
            onDelete={deleteCost}
          />
      </Modal>

      <ProjectFormModal open={modal === "edit"} project={p} onClose={() => setModal(null)} onSaved={closeAndReload} />
      <CostModal
        open={modal === "cost"}
        projectId={id}
        entry={editingCost}
        onClose={() => {
          setModal(null);
          setEditingCost(null);
        }}
        onSaved={closeAndReload}
      />
      <ConsumeModal
        target={consumeTarget}
        projectId={id}
        onClose={() => setConsumeTarget(null)}
        onSaved={() => {
          setConsumeTarget(null);
          load();
        }}
      />
      <BoqModal open={modal === "boq"} projectId={id} onClose={() => setModal(null)} onSaved={closeAndReload} />
      <RequirementModal
        open={modal === "requirement"}
        onClose={() => setModal(null)}
        onSaved={load}
        projectId={id}
        materials={requirementMaterials}
      />
      <NonBillableIssueModal
        open={nonBillableOpen}
        projectId={id}
        onClose={() => setNonBillableOpen(false)}
        onSaved={load}
      />
      <NewTransferModal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        lockFrom={{ project: { _id: d.project._id, projectId: d.project.projectId, name: d.project.name } }}
        onCreated={(transferId) => {
          setTransferOpen(false);
          load();
          router.push(`/transfers/${transferId}`);
        }}
      />
      <Modal open={raisingTicket} onClose={() => !ticketBusy && setRaisingTicket(false)} title="Raise ticket" maxWidth="max-w-lg">
        <div className="space-y-4">
          <FormTextarea
            label="Problem description"
            placeholder="Describe the problem…"
            rows={5}
            value={ticketDesc}
            onChange={(e) => setTicketDesc(e.target.value)}
            autoFocus
          />
          {ticketError && <p className="text-[13px] text-neg">{ticketError}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRaisingTicket(false)} disabled={ticketBusy}>
              Cancel
            </Button>
            <Button onClick={raiseTicket} disabled={ticketBusy}>
              {ticketBusy ? "Raising…" : "Raise ticket"}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function SectionRows({ section, lines, showRates }: { section: string; lines: Overview["boq"]; showRates: boolean }) {
  const amount = (b: Overview["boq"][number]) => b.quantity * ((b.supplyRate ?? 0) + (b.installRate ?? 0));
  const subtotal = lines.reduce((s, b) => s + amount(b), 0);
  return (
    <>
      <tr>
        <td colSpan={showRates ? 6 : 4} className="px-3.5 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-500">
          {section}
        </td>
        {showRates && <td className="px-3.5 pt-4 pb-1.5 text-right tnum text-[11.5px] text-ink-500">{inr(subtotal)}</td>}
      </tr>
      {lines.map((b) => (
        <tr key={b._id} className="hover:bg-paper-100/80">
          <td className="td font-mono text-[12px] text-ink-500">{b.itemNo}</td>
          <td className="td max-w-[420px]">{b.description}</td>
          <td className="td text-ink-500">{b.unit}</td>
          <td className="tdn">{qty(b.quantity)}</td>
          {showRates && (
            <>
              <td className="tdn">{inrRate(b.supplyRate ?? 0)}</td>
              <td className="tdn">{inrRate(b.installRate ?? 0)}</td>
              <td className="tdn font-medium">{inr(amount(b))}</td>
            </>
          )}
        </tr>
      ))}
    </>
  );
}
