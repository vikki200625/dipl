"use client";

import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Check, Search, Trash2, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormSelect } from "@/components/ui/form-field";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { qtyDual } from "@/lib/format";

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
}

/** A project's own fixed end of the move — set when opened from a project page, so that side can't be changed. */
export interface LockedParty {
  project: ProjectOption;
}

/**
 * Moves material from a project or inventory to another project or inventory,
 * and generates the stock-transfer document for it. Same form either way —
 * only what's offered as "available" to pick from changes with the source.
 */
export function NewTransferModal({
  open,
  onClose,
  onCreated,
  lockFrom,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (transferId: string) => void;
  lockFrom?: LockedParty;
}) {
  const [fromType, setFromType] = useState<Party>(lockFrom ? "project" : "inventory");
  const [fromProjectId, setFromProjectId] = useState(lockFrom?.project._id ?? "");
  const [toType, setToType] = useState<Party>(lockFrom ? "inventory" : "project");
  const [toProjectId, setToProjectId] = useState("");
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectMaterials, setProjectMaterials] = useState<(Line & { available: number })[]>([]);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Line[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setFromType(lockFrom ? "project" : "inventory");
      setFromProjectId(lockFrom?.project._id ?? "");
      setToType(lockFrom ? "inventory" : "project");
      setToProjectId("");
      setSearch("");
      setResults([]);
      setLines([]);
      setNotes("");
      setError("");
      setSuccess(null);
    }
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
          j.data.map((m: { materialId: string; sku: string; name: string; unit: string; countedUnit?: string; countedUnitSize?: number; balance: number }) => ({
            materialId: m.materialId,
            productId: m.sku,
            name: m.name,
            unit: m.unit,
            countedUnit: m.countedUnit,
            countedUnitSize: m.countedUnitSize,
            available: m.balance,
            quantity: "",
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
            j.data.map((m: { _id: string; productId: string; name: string; size?: string; unit: string; available: number; countedUnit?: string; countedUnitSize?: number }) => ({
              materialId: m._id,
              productId: m.productId,
              name: m.name,
              size: m.size,
              unit: m.unit,
              countedUnit: m.countedUnit,
              countedUnitSize: m.countedUnitSize,
              available: m.available,
              quantity: "1",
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
    ? projectMaterials.filter((m) => !lines.some((l) => l.materialId === m.materialId) && m.name.toLowerCase().includes(search.trim().toLowerCase()))
    : [];

  function addLine(l: Line) {
    setLines((prev) => (prev.some((x) => x.materialId === l.materialId) ? prev : [...prev, { ...l, quantity: l.quantity || "1" }]));
    setSearch("");
    setResults([]);
  }
  function updateLine(i: number, quantity: string) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, quantity } : l)));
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
    if (fromType === "inventory" && toType === "inventory") return setError("Choose a destination other than inventory.");
    if (lines.length === 0) return setError("Add at least one material.");
    if (lines.some((l) => !(Number(l.quantity) > 0))) return setError("Every line needs a quantity above zero.");
    if (lines.some((l) => Number(l.quantity) > l.available + 1e-6)) return setError("A line asks for more than is available.");

    setSaving(true);
    setError("");
    const res = await apiPost("/api/stock-transfers", {
      fromType,
      fromProject: fromType === "project" ? fromProjectId : undefined,
      toType,
      toProject: toType === "project" ? toProjectId : undefined,
      lines: lines.map((l) => ({ material: l.materialId, quantity: Number(l.quantity) })),
      notes: notes.trim() || undefined,
    });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not record the transfer.");
    setSuccess(res.data._id);
  }

  if (success) {
    return (
      <Modal open={open} onClose={onClose} title="Transfer recorded" maxWidth="max-w-md">
        <div className="flex flex-col items-center text-center py-6">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-pos/10 text-pos">
            <Check className="h-7 w-7" strokeWidth={2.5} />
          </div>
          <h3 className="mt-4 text-[18px] font-serif text-ink-900">Stock transferred</h3>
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
    <Modal open={open} onClose={onClose} title="Transfer material" maxWidth="max-w-2xl">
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
                  <option value="inventory">Inventory / Warehouse</option>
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
                <option value="inventory">Inventory / Warehouse</option>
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
              {(fromType === "inventory" ? results : projectSearchMatches).filter((m) => !lines.some((l) => l.materialId === m.materialId)).length > 0 && (
                <div className="absolute z-10 mt-1 w-full max-h-72 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
                  {(fromType === "inventory" ? results : projectSearchMatches)
                    .filter((m) => !lines.some((l) => l.materialId === m.materialId))
                    .map((m) => (
                      <button
                        key={m.materialId}
                        type="button"
                        onClick={() => addLine(m)}
                        className="w-full text-left px-3.5 py-3 flex items-center justify-between gap-4 hover:bg-paper-100 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-medium text-ink-900 truncate">{m.name}</div>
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
                  <tr key={l.materialId}>
                    <td className="px-3 py-2.5">
                      <div className="text-[13px] font-medium text-ink-900">{l.name}</div>
                      <div className="text-[11.5px] text-ink-400 font-mono">
                        {l.productId}
                        {l.size && <span className="font-sans"> · {l.size}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right tnum text-[12.5px] text-ink-500 whitespace-nowrap">
                      {qtyDual(l.available, l.unit, l.name, l.countedUnit, l.countedUnitSize)}
                    </td>
                    <td className="px-3 py-2.5">
                      <input
                        type="number"
                        min={0}
                        max={l.available}
                        value={l.quantity}
                        onChange={(e) => updateLine(i, e.target.value)}
                        placeholder={l.unit}
                        className={clsx("field !py-1.5 !text-[12.5px] text-right", !(Number(l.quantity) > 0) && "!border-neg")}
                      />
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
            {saving ? "Recording…" : "Record transfer"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
