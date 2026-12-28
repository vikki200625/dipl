"use client";

import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Check, Search, Trash2, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormSelect, FormInput } from "@/components/ui/form-field";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { countedUnitOf, qtyDual } from "@/lib/format";

interface MaterialOption {
  _id: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  available: number;
  countedUnit?: string;
  countedUnitSize?: number;
}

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
  available: number;
  countedUnit?: string;
  countedUnitSize?: number;
  quantity: string;
  // Convenience only — typing a piece count fills a suggested quantity below,
  // which stays fully editable: a part-used one never converts back to an
  // exact multiple of the counted size. Never shown for metre items.
  pieces: string;
}

type Reason = "" | "project_return" | "other";

/**
 * Adds stock to one or more materials already in the catalogue — outside the
 * normal vendor-delivery flow (e.g. material returned from a project site).
 * Always increases quantity; a reason is required for every batch.
 */
export function AddStockModal({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => void }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<MaterialOption[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [reason, setReason] = useState<Reason>("");
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setSearch("");
      setResults([]);
      setLines([]);
      setReason("");
      setProjectId("");
      setNote("");
      setError("");
      setSuccess(false);
    }
  }

  useEffect(() => {
    if (!open || reason !== "project_return") return;
    apiFetch("/api/projects?limit=200&sort=name").then((j) => j.success && setProjects(j.data));
  }, [open, reason]);

  useEffect(() => {
    if (!search.trim()) {
      queueMicrotask(() => setResults([]));
      return;
    }
    const t = setTimeout(() => {
      apiFetch(`/api/materials?search=${encodeURIComponent(search.trim())}&limit=10`).then((j) => {
        if (j.success) setResults(j.data);
      });
    }, 200);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setResults([]);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function addLine(m: MaterialOption) {
    setLines((prev) =>
      prev.some((l) => l.materialId === m._id)
        ? prev
        : [
            ...prev,
            {
              materialId: m._id,
              productId: m.productId,
              name: m.name,
              size: m.size,
              unit: m.unit,
              available: m.available,
              countedUnit: m.countedUnit,
              countedUnitSize: m.countedUnitSize,
              quantity: "1",
              pieces: "",
            },
          ]
    );
    setSearch("");
    setResults([]);
    setError("");
  }

  const anyCounted = lines.some((l) => countedUnitOf(l.unit, l.name, l.countedUnit, l.countedUnitSize));

  function updateLine(i: number, quantity: string) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, quantity } : l)));
  }

  function updatePieces(i: number, pieces: string) {
    setLines((prev) =>
      prev.map((l, j) => {
        if (j !== i) return l;
        const counted = countedUnitOf(l.unit, l.name, l.countedUnit, l.countedUnitSize);
        const n = Number(pieces);
        const quantity = counted && n > 0 ? String(Math.round(n * counted.size * 100) / 100) : l.quantity;
        return { ...l, pieces, quantity };
      })
    );
  }

  function removeLine(i: number) {
    setLines((prev) => prev.filter((_, j) => j !== i));
  }

  async function submit() {
    if (lines.length === 0) return setError("Add at least one material.");
    if (lines.some((l) => !(Number(l.quantity) > 0))) return setError("Every line needs a quantity above zero.");
    if (!reason) return setError("Choose a reason.");
    if (reason === "project_return" && projectId !== "other" && !projectId) return setError("Choose a project.");
    if (reason === "project_return" && projectId === "other" && !note.trim()) return setError("Add the project / source name.");
    if (reason === "other" && !note.trim()) return setError("Add a reason.");

    setSaving(true);
    setError("");

    // A real project is chosen: this is a proper transfer out of that project's
    // stock, not just a number typed into inventory — it must actually deduct
    // from the project (and gets its own transfer document), so it goes through
    // the shared stock-transfer endpoint instead of the plain adjust one.
    if (reason === "project_return" && projectId !== "other") {
      const res = await apiPost("/api/stock-transfers", {
        fromType: "project",
        fromProject: projectId,
        toType: "inventory",
        lines: lines.map((l) => ({ material: l.materialId, quantity: Number(l.quantity) })),
      });
      setSaving(false);
      if (res.success === false) return setError(res.error?.message ?? "Could not record the transfer.");
      setSuccess(true);
      onAdded();
      return;
    }

    const extra = reason === "project_return" ? { note: note.trim() } : { note: note.trim() };
    for (const l of lines) {
      const res = await apiPost("/api/inventory/adjust", {
        material: l.materialId,
        quantity: Number(l.quantity),
        reason,
        ...extra,
      });
      if (res.success === false) {
        setSaving(false);
        return setError(`${l.name}: ${res.error?.message ?? "could not add"}`);
      }
    }
    setSaving(false);
    setSuccess(true);
    onAdded();
  }

  if (success) {
    return (
      <Modal open={open} onClose={onClose} title="Material added" maxWidth="max-w-md">
        <div className="flex flex-col items-center text-center py-6">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-pos/10 text-pos">
            <Check className="h-7 w-7" strokeWidth={2.5} />
          </div>
          <h3 className="mt-4 text-[18px] font-serif text-ink-900">Stock updated</h3>
          <p className="mt-1.5 max-w-xs text-[13px] text-ink-500">
            {lines.length} material{lines.length === 1 ? "" : "s"} added to the catalogue.
          </p>
          <Button className="mt-6" onClick={onClose}>
            Done
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title="Add Material" maxWidth="max-w-2xl">
      <p className="text-[13px] text-ink-500 mb-5">
        Add quantity to materials already in the catalogue — stock coming back in outside a vendor delivery.
      </p>

      <div className="space-y-5">
        <div className="relative" ref={boxRef}>
          <div className="label mb-1.5">Material</div>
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
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {results.length > 0 && (
              <div className="absolute z-10 mt-1 w-full max-h-72 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
                {results
                  .filter((m) => !lines.some((l) => l.materialId === m._id))
                  .map((m) => (
                    <button
                      key={m._id}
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
                        {qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} on hand
                      </div>
                    </button>
                  ))}
              </div>
            )}
            {search.trim() && results.length === 0 && (
              <div className="absolute z-10 mt-1 w-full card px-3 py-3 text-center text-[12.5px] text-ink-400 shadow-lg">
                No materials match &ldquo;{search.trim()}&rdquo;.
              </div>
            )}
          </div>
          <p className="mt-1.5 text-[11.5px] text-ink-400">Pick as many materials as you need — each gets added as its own line below.</p>
        </div>

        {lines.length === 0 ? (
          <p className="text-[12.5px] text-ink-400 text-center py-6 border border-dashed border-paper-300">
            No materials added yet.
          </p>
        ) : (
          <div className="border border-paper-200 overflow-hidden">
            {/* Mobile: stacked cards */}
            <div className="divide-y divide-paper-200 sm:hidden">
              {lines.map((l, i) => {
                const counted = countedUnitOf(l.unit, l.name, l.countedUnit, l.countedUnitSize);
                return (
                  <div key={l.materialId} className="p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-ink-900">{l.name}</div>
                        <div className="text-[11.5px] text-ink-400 font-mono">
                          {l.productId}
                          {l.size && <span className="font-sans"> · {l.size}</span>}
                        </div>
                        <div className="mt-0.5 text-[11px] text-ink-400 tnum">
                          {qtyDual(l.available, l.unit, l.name, l.countedUnit, l.countedUnitSize)} on hand
                        </div>
                      </div>
                      <button type="button" onClick={() => removeLine(i)} className="-mr-1 shrink-0 p-1.5 text-ink-400 hover:text-neg" aria-label={`Remove ${l.name}`}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    <div className={clsx("mt-2.5 grid gap-2", counted ? "grid-cols-2" : "grid-cols-1")}>
                      {counted && (
                        <label className="block">
                          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-ink-400">{counted.unit} returned</span>
                          <input
                            type="number"
                            min={0}
                            value={l.pieces}
                            onChange={(e) => updatePieces(i, e.target.value)}
                            placeholder={counted.unit}
                            className="field !py-2 !text-[13px] text-right"
                          />
                        </label>
                      )}
                      <label className="block">
                        <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
                          {counted ? `${l.unit} (exact)` : `Quantity to add (${l.unit})`}
                        </span>
                        <input
                          type="number"
                          min={0}
                          value={l.quantity}
                          onChange={(e) => updateLine(i, e.target.value)}
                          className={clsx("field !py-2 !text-[13px] text-right", !(Number(l.quantity) > 0) && "!border-neg")}
                        />
                      </label>
                    </div>
                    {counted && (
                      <p className="mt-1.5 text-[10.5px] text-ink-400">
                        {counted.unit} fills in a suggested {l.unit} figure — correct it if a piece was partly used on site.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Tablet / desktop: table */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full min-w-[560px]">
                <thead>
                  <tr>
                    <th className="th">Material</th>
                    <th className="th w-28 text-right">On hand</th>
                    {anyCounted && <th className="th w-24 text-right">Pieces</th>}
                    <th className="th w-36 text-right">Qty to add</th>
                    <th className="th w-10" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const counted = countedUnitOf(l.unit, l.name, l.countedUnit, l.countedUnitSize);
                    return (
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
                        {anyCounted && (
                          <td className="px-3 py-2.5">
                            {counted && (
                              <input
                                type="number"
                                min={0}
                                value={l.pieces}
                                onChange={(e) => updatePieces(i, e.target.value)}
                                placeholder={counted.unit}
                                className="field !py-1.5 !text-[12.5px] text-right"
                              />
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              value={l.quantity}
                              onChange={(e) => updateLine(i, e.target.value)}
                              className={clsx("field !py-1.5 !text-[12.5px] text-right", !(Number(l.quantity) > 0) && "!border-neg")}
                            />
                            <span className="w-7 shrink-0 text-[12px] text-ink-500">{l.unit}</span>
                          </div>
                        </td>
                        <td className="px-2 py-2.5 text-center">
                          <button type="button" onClick={() => removeLine(i)} className="p-1.5 text-ink-400 hover:text-neg" aria-label={`Remove ${l.name}`}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {anyCounted && (
                <p className="px-3 py-2 text-[11px] text-ink-400 border-t border-paper-200">
                  Pieces fills in a suggested quantity — correct it if a piece was partly used on site.
                </p>
              )}
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <FormSelect label="Reason" required value={reason} onChange={(e) => setReason(e.target.value as Reason)}>
            <option value="">Select reason</option>
            <option value="project_return">Returned from project</option>
            <option value="other">Other</option>
          </FormSelect>

          {reason === "project_return" && (
            <FormSelect label="Project" required value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Select project</option>
              {projects.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
              <option value="other">Other</option>
            </FormSelect>
          )}
        </div>

        {reason === "project_return" && projectId === "other" && (
          <FormInput label="Project / source name" required value={note} onChange={(e) => setNote(e.target.value)} placeholder="Where this came back from…" />
        )}

        {reason === "other" && (
          <FormInput label="Reason" required value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why is this being added…" />
        )}

        {error && <p className="text-[13px] text-neg">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving || lines.length === 0}>
            {saving ? "Adding…" : "Add Material"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
