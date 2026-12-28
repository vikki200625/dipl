"use client";

import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Check, Search, Trash2, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { PiecesInput } from "@/components/ui/pieces-input";
import { apiFetch, apiPatch, apiPost } from "@/hooks/use-api";
import { qtyDual } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";

type Party = "project" | "inventory";

interface ProjectOption {
  _id: string;
  projectId: string;
  name: string;
}

interface Line {
  materialId: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  available: number;
  quantity: string;
  /** Pipe only: pieces, typed by hand. */
  pieces?: string;
  /** Which nature's balance this line draws from, when the source holds both. */
  billingType?: "billable" | "non-billable";
}

const lineKey = (l: { materialId: string; billingType?: string }) => `${l.materialId}|${l.billingType ?? ""}`;

/** A project's own fixed end of the move — set when opened from a project page, so that side can't be changed. */
export interface LockedParty {
  project: ProjectOption;
}

/** An existing transfer to edit instead of creating a new one. */
export interface EditingTransfer {
  _id: string;
  fromType: Party;
  fromProject?: { _id: string } | null;
  toType: Party;
  toProject?: { _id: string } | null;
  lines: { material: string; productId: string; name: string; make?: string; size?: string; unit: string; countedUnit?: string; countedUnitSize?: number; quantity: number; pieces?: number; billingType?: string }[];
  senderName?: string;
  senderPhone?: string;
  receiverName?: string;
  receiverPhone?: string;
  notes?: string;
}

/**
 * Moves material from a project or inventory to another project or inventory,
 * and generates the stock-transfer document for it. Same form either way —
 * only what's offered as "available" to pick from changes with the source.
 * Pass `editing` to instead update an existing transfer via PATCH.
 */
export function NewTransferModal({
  open,
  onClose,
  onCreated,
  lockFrom,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (transferId: string) => void;
  lockFrom?: LockedParty;
  editing?: EditingTransfer | null;
}) {
  const [fromType, setFromType] = useState<Party>(editing ? editing.fromType : lockFrom ? "project" : "inventory");
  const [fromProjectId, setFromProjectId] = useState(editing ? editing.fromProject?._id ?? "" : lockFrom?.project._id ?? "");
  const [toType, setToType] = useState<Party>(editing ? editing.toType : lockFrom ? "inventory" : "project");
  const [toProjectId, setToProjectId] = useState(editing?.toProject?._id ?? "");
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectMaterials, setProjectMaterials] = useState<(Line & { available: number })[]>([]);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Line[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [senderName, setSenderName] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [receiverName, setReceiverName] = useState("");
  const [receiverPhone, setReceiverPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setFromType(editing ? editing.fromType : lockFrom ? "project" : "inventory");
      setFromProjectId(editing ? editing.fromProject?._id ?? "" : lockFrom?.project._id ?? "");
      setToType(editing ? editing.toType : lockFrom ? "inventory" : "project");
      setToProjectId(editing?.toProject?._id ?? "");
      setSearch("");
      setResults([]);
      setLines(
        editing
          ? editing.lines.map((l) => ({
              materialId: l.material,
              productId: l.productId,
              name: l.name,
              size: l.size,
              unit: l.unit,
              countedUnit: l.countedUnit,
              countedUnitSize: l.countedUnitSize,
              available: l.quantity,
              quantity: String(l.quantity),
              pieces: l.pieces ? String(l.pieces) : "",
              billingType: l.billingType === "non-billable" ? "non-billable" : l.billingType === "billable" ? "billable" : undefined,
            }))
          : []
      );
      setSenderName(editing?.senderName ?? "");
      setSenderPhone(editing?.senderPhone ?? "");
      setReceiverName(editing?.receiverName ?? "");
      setReceiverPhone(editing?.receiverPhone ?? "");
      setNotes(editing?.notes ?? "");
      setError("");
      setSuccess(null);
    }
  }

  // Edits must reuse the same source: capacity the old transfer's own lines will free up once
  // it's undone, available again only while the form still points at that same from-side.
  const sameSourceAsEditing =
    !!editing && fromType === editing.fromType && (fromType === "inventory" ? true : fromProjectId === (editing.fromProject?._id ?? ""));
  function freedQty(materialId: string, billingType?: string) {
    if (!sameSourceAsEditing) return 0;
    const nature = billingType ?? "billable";
    return editing!.lines
      .filter((l) => l.material === materialId && (l.billingType ?? "billable") === nature)
      .reduce((s, l) => s + l.quantity, 0);
  }

  // Live inventory availability for lines an edit inherited that are sourced from inventory —
  // fetched once, merged with the freed quantity at read time rather than written into `lines`.
  const [invAvailable, setInvAvailable] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!editing || editing.fromType !== "inventory") return;
    let live = true;
    Promise.all(
      editing.lines.map((l) =>
        apiFetch(`/api/materials?search=${encodeURIComponent(l.productId)}&limit=5`).then((j) => ({
          materialId: l.material,
          available: j.success ? j.data.find((m: { _id: string }) => m._id === l.material)?.available ?? l.quantity : l.quantity,
        }))
      )
    ).then((found) => {
      if (!live) return;
      setInvAvailable(Object.fromEntries(found.map((f) => [f.materialId, f.available])));
    });
    return () => {
      live = false;
    };
  }, [editing]);

  /** The true cap for a line already on the form: its live balance plus whatever the edit's own undo frees up. */
  function effectiveAvailable(l: Line): number {
    const freed = freedQty(l.materialId, l.billingType);
    if (fromType === "project") {
      const match = projectMaterials.find(
        (m) => m.materialId === l.materialId && (m.billingType ?? "billable") === (l.billingType ?? "billable"),
      );
      if (match) return match.available + freed;
    } else if (l.materialId in invAvailable) {
      return invAvailable[l.materialId] + freed;
    }
    return l.available;
  }

  useEffect(() => {
    if (!open) return;
    apiFetch("/api/projects?limit=200&sort=name").then((j) => j.success && setProjects(j.data));
  }, [open]);

  // Pull the current project's balances fresh every time the source project changes —
  // what's actually still at site is what decides how much can be moved out of it.
  useEffect(() => {
    if (!open || fromType !== "project" || !fromProjectId) {
      queueMicrotask(() => setProjectMaterials([]));
      return;
    }
    apiFetch(`/api/projects/${fromProjectId}/transferable-materials`).then(
      (j) =>
        j.success &&
        setProjectMaterials(
          j.data.map((m: { materialId: string; sku: string; name: string; size?: string; unit: string; countedUnit?: string; countedUnitSize?: number; balance: number; billingType?: string }) => ({
            materialId: m.materialId,
            productId: m.sku,
            name: m.name,
            size: m.size,
            unit: m.unit,
            countedUnit: m.countedUnit,
            countedUnitSize: m.countedUnitSize,
            available: m.balance,
            quantity: "",
            billingType: m.billingType === "non-billable" ? ("non-billable" as const) : ("billable" as const),
          }))
        )
    );
  }, [open, fromType, fromProjectId]);

  useEffect(() => {
    if (fromType !== "inventory" || !search.trim()) {
      queueMicrotask(() => setResults([]));
      return;
    }
    const t = setTimeout(() => {
      apiFetch(`/api/materials?search=${encodeURIComponent(search.trim())}&limit=10`).then((j) => {
        if (j.success)
          setResults(
            j.data.map((m: { _id: string; productId: string; name: string; size?: string; unit: string; available: number; countedUnit?: string; countedUnitSize?: number; billingType?: string }) => ({
              materialId: m._id,
              productId: m.productId,
              name: m.name,
              size: m.size,
              unit: m.unit,
              countedUnit: m.countedUnit,
              countedUnitSize: m.countedUnitSize,
              available: m.available,
              quantity: "1",
              billingType: m.billingType === "non-billable" ? ("non-billable" as const) : undefined,
            }))
          );
      });
    }, 200);
    return () => clearTimeout(t);
  }, [fromType, search]);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setResults([]);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const projectSearchMatches = search.trim()
    ? projectMaterials.filter((m) => !lines.some((l) => lineKey(l) === lineKey(m)) && m.name.toLowerCase().includes(search.trim().toLowerCase()))
    : [];

  function addLine(l: Line) {
    setLines((prev) => (prev.some((x) => lineKey(x) === lineKey(l)) ? prev : [...prev, { ...l, quantity: l.quantity || "1" }]));
    setSearch("");
    setResults([]);
  }
  function updateLine(i: number, quantity: string) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, quantity } : l)));
  }
  function updatePieces(i: number, pieces: string) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, pieces } : l)));
  }
  function removeLine(i: number) {
    setLines((prev) => prev.filter((_, j) => j !== i));
  }

  const otherProjects = (excludeId: string) => projects.filter((p) => p._id !== excludeId);

  async function submit() {
    if (fromType === "project" && !fromProjectId) return setError("Choose the project to move material out of.");
    if (toType === "project" && !toProjectId) return setError("Choose the project to move material into.");
    if (fromType === "project" && toType === "project" && fromProjectId === toProjectId)
      return setError("The source and destination projects must be different.");
    if (fromType === "inventory" && toType === "inventory") return setError("Choose a destination other than DIPL Godown.");
    if (lines.length === 0) return setError("Add at least one material.");
    if (lines.some((l) => !(Number(l.quantity) > 0))) return setError("Every line needs a quantity above zero.");
    if (lines.some((l) => Number(l.quantity) > effectiveAvailable(l) + 1e-6)) return setError("A line asks for more than is available.");

    const badPieces = lines.find((l) => parsePieces(l.pieces) === null);
    if (badPieces) return setError(`${badPieces.name}: ${PIECES_ERROR}.`);

    setSaving(true);
    setError("");
    const body = {
      fromType,
      fromProject: fromType === "project" ? fromProjectId : undefined,
      toType,
      toProject: toType === "project" ? toProjectId : undefined,
      lines: lines.map((l) => ({ material: l.materialId, quantity: Number(l.quantity), pieces: l.pieces, billingType: l.billingType })),
      senderName: senderName.trim() || undefined,
      senderPhone: senderPhone.trim() || undefined,
      receiverName: receiverName.trim() || undefined,
      receiverPhone: receiverPhone.trim() || undefined,
      notes: notes.trim() || undefined,
    };
    const res = editing ? await apiPatch(`/api/stock-transfers/${editing._id}`, body) : await apiPost("/api/stock-transfers", body);
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? `Could not ${editing ? "update" : "record"} the transfer.`);
    setSuccess(res.data._id);
  }

  if (success) {
    return (
      <Modal open={open} onClose={onClose} title={editing ? "Transfer updated" : "Transfer recorded"} maxWidth="max-w-md">
        <div className="flex flex-col items-center text-center py-6">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-pos/10 text-pos">
            <Check className="h-7 w-7" strokeWidth={2.5} />
          </div>
          <h3 className="mt-4 text-[18px] font-serif text-ink-900">{editing ? "Transfer updated" : "Stock transferred"}</h3>
          <p className="mt-1.5 max-w-xs text-[13px] text-ink-500">The document is ready — download it as a PDF from the transfer page.</p>
          <div className="mt-6 flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button onClick={() => onCreated(success)}>View transfer</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title={editing ? "Edit transfer" : "Transfer material"} maxWidth="max-w-2xl">
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            {lockFrom ? (
              <>
                <div className="label mb-1.5">From</div>
                <div className="field !bg-paper-100 text-[13px] text-ink-700">
                  {lockFrom.project.projectId} · {lockFrom.project.name}
                </div>
              </>
            ) : (
              <div className="space-y-2">
                <FormSelect
                  label="From"
                  value={fromType}
                  onChange={(e) => {
                    setFromType(e.target.value as Party);
                    setLines([]);
                  }}
                >
                  <option value="inventory">DIPL Godown</option>
                  <option value="project">A project</option>
                </FormSelect>
                {fromType === "project" && (
                  <FormSelect
                    label="Source project"
                    value={fromProjectId}
                    onChange={(e) => {
                      setFromProjectId(e.target.value);
                      setLines([]);
                    }}
                  >
                    <option value="">Select project</option>
                    {otherProjects(toType === "project" ? toProjectId : "").map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.projectId} · {p.name}
                      </option>
                    ))}
                  </FormSelect>
                )}
              </div>
            )}
          </div>
          <div>
            <div className="space-y-2">
              <FormSelect label="To" value={toType} onChange={(e) => setToType(e.target.value as Party)}>
                <option value="project">A project</option>
                <option value="inventory">DIPL Godown</option>
              </FormSelect>
              {toType === "project" && (
                <FormSelect label="Destination project" value={toProjectId} onChange={(e) => setToProjectId(e.target.value)}>
                  <option value="">Select project</option>
                  {otherProjects(fromType === "project" ? fromProjectId : "").map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.projectId} · {p.name}
                    </option>
                  ))}
                </FormSelect>
              )}
            </div>
          </div>
        </div>

        <div className="relative" ref={boxRef}>
          <div className="label mb-1.5">Material</div>
          {fromType === "project" && !fromProjectId ? (
            <p className="text-[12.5px] text-ink-400">Choose the source project first.</p>
          ) : (
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
              <input
                type="text"
                placeholder="Search material by code or name…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="field !pl-8 !pr-8"
              />
              {search && (
                <button type="button" onClick={() => setSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700" aria-label="Clear search">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              {(fromType === "inventory" ? results : projectSearchMatches).filter((m) => !lines.some((l) => lineKey(l) === lineKey(m))).length > 0 && (
                <div className="absolute z-10 mt-1 w-full max-h-72 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
                  {(fromType === "inventory" ? results : projectSearchMatches)
                    .filter((m) => !lines.some((l) => lineKey(l) === lineKey(m)))
                    .map((m) => (
                      <button
                        key={lineKey(m)}
                        type="button"
                        onClick={() => addLine(m)}
                        className="w-full text-left px-3.5 py-3 flex items-center justify-between gap-4 hover:bg-paper-100 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-medium text-ink-900 truncate">
                            {m.name}
                            {m.billingType === "non-billable" && <span className="ml-1.5 text-pos">· non-billable</span>}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-ink-400 font-mono">
                            {m.productId}
                            {m.size && <span className="font-sans"> · {m.size}</span>}
                          </div>
                        </div>
                        <div className="shrink-0 whitespace-nowrap text-[12px] tnum text-ink-500">
                          {qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} available
                        </div>
                      </button>
                    ))}
                </div>
              )}
              {search.trim() && (fromType === "inventory" ? results : projectSearchMatches).length === 0 && (
                <div className="absolute z-10 mt-1 w-full card px-3 py-3 text-center text-[12.5px] text-ink-400 shadow-lg">
                  No materials match &ldquo;{search.trim()}&rdquo;.
                </div>
              )}
            </div>
          )}
        </div>

        {lines.length > 0 && (
          <div className="border border-paper-200 overflow-hidden">
            <table className="w-full min-w-[480px]">
              <thead>
                <tr>
                  <th className="th">Material</th>
                  <th className="th w-28 text-right">Available</th>
                  <th className="th w-28 text-right">Qty to move</th>
                  <th className="th w-10" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={lineKey(l)}>
                    <td className="px-3 py-2.5">
                      <div className="text-[13px] font-medium text-ink-900">
                        {l.name}
                        {l.billingType === "non-billable" && <span className="ml-1.5 text-pos">· non-billable</span>}
                      </div>
                      <div className="text-[11.5px] text-ink-400 font-mono">
                        {l.productId}
                        {l.size && <span className="font-sans"> · {l.size}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right tnum text-[12.5px] text-ink-500 whitespace-nowrap">
                      {qtyDual(effectiveAvailable(l), l.unit, l.name, l.countedUnit, l.countedUnitSize)}
                    </td>
                    <td className="px-3 py-2.5">
                      <input
                        type="number"
                        min={0}
                        max={effectiveAvailable(l)}
                        value={l.quantity}
                        onChange={(e) => updateLine(i, e.target.value)}
                        placeholder={l.unit}
                        className={clsx("field !py-1.5 !text-[12.5px] text-right", !(Number(l.quantity) > 0) && "!border-neg")}
                      />
                      {takesPieces(l.unit, l.name) && (
                        <div className="mt-1 flex justify-end">
                          <PiecesInput name={l.name} value={l.pieces ?? ""} onChange={(v) => updatePieces(i, v)} className="!w-16 !py-1.5 !text-[12.5px]" />
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-center">
                      <button type="button" onClick={() => removeLine(i)} className="p-1.5 text-ink-400 hover:text-neg" aria-label={`Remove ${l.name}`}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <FormInput label="Sender's name" value={senderName} onChange={(e) => setSenderName(e.target.value)} placeholder="Who is sending" />
          <FormInput label="Sender's phone" value={senderPhone} onChange={(e) => setSenderPhone(e.target.value)} placeholder="Sender's number" />
          <FormInput label="Receiver's name" value={receiverName} onChange={(e) => setReceiverName(e.target.value)} placeholder="Who is receiving" />
          <FormInput label="Receiver's phone" value={receiverPhone} onChange={(e) => setReceiverPhone(e.target.value)} placeholder="Receiver's number" />
        </div>

        <div>
          <div className="label mb-1.5">Notes (optional)</div>
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className="field" placeholder="Why this is moving…" />
        </div>

        {error && <p className="text-[13px] text-neg">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving || lines.length === 0}>
            {saving ? (editing ? "Saving…" : "Recording…") : editing ? "Save changes" : "Record transfer"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
