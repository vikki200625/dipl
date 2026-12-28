"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormInput, FormTextarea } from "@/components/ui/form-field";
import { apiFetchAll, apiPost } from "@/hooks/use-api";
import { inrRate, qtyDual } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { matchesSearch } from "@/lib/search";

interface StockMaterial {
  _id: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  category?: string;
  available: number;
  purchasePrice: number;
  countedUnit?: string;
  countedUnitSize?: number;
}

/** Issue our own stock to a project at DIPL's cost — never charged to the customer. */
export function NonBillableIssueModal({
  open,
  projectId,
  onClose,
  onSaved,
}: {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [catalog, setCatalog] = useState<StockMaterial[]>([]);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<StockMaterial | null>(null);
  const [quantity, setQuantity] = useState("");
  const [pieces, setPieces] = useState("");
  const [rate, setRate] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    apiFetchAll("/api/materials?sort=productId").then((j) => j.success && setCatalog(j.data));
  }, [open]);

  function reset() {
    setSearch("");
    setSelected(null);
    setQuantity("");
    setPieces("");
    setRate("");
    setReferenceNo("");
    setNote("");
    setDate("");
    setError("");
  }

  const hits = useMemo(() => {
    if (!search.trim()) return [];
    return catalog
      .filter((m) => matchesSearch([m.name, m.productId, m.size], search))
      .slice(0, 30);
  }, [catalog, search]);

  function pick(m: StockMaterial) {
    setSelected(m);
    setPieces("");
    setSearch("");
    setRate(String(m.purchasePrice || ""));
    setError("");
  }

  async function save() {
    if (!selected) return setError("Choose a material from the catalogue.");
    if (!(Number(quantity) > 0)) return setError("Quantity must be above zero.");
    if (Number(quantity) > selected.available)
      return setError(
        `Only ${qtyDual(selected.available, selected.unit, selected.name, selected.countedUnit, selected.countedUnitSize)} is available to issue.`
      );
    if (parsePieces(pieces) === null) return setError(`${PIECES_ERROR}.`);
    if (!(Number(rate) >= 0)) return setError("Cost rate cannot be negative.");
    setSaving(true);
    setError("");
    const res = await apiPost(`/api/projects/${projectId}/non-billable`, {
      material: selected._id,
      quantity: Number(quantity),
      pieces,
      rate: Number(rate),
      referenceNo,
      note,
      date,
    });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not issue the material.");
    reset();
    onSaved?.();
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title="Add non-billable issue" maxWidth="max-w-xl">
      <p className="mb-4 text-[12.5px] text-ink-500">
        Material issued from our own inventory at DIPL&apos;s cost. It is <strong>not charged to the customer</strong> and stays
        out of the BOQ.
      </p>

      <div className="space-y-4">
        <div className="relative" ref={searchRef}>
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            className="field !pl-8"
            placeholder="Search the whole catalogue by name or code…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            disabled={!!selected}
          />
          {selected && (
            <button
              type="button"
              onClick={() => setSelected(null)}
              aria-label="Change material"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {!selected && hits.length > 0 && (
            <div className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto card divide-y divide-paper-200 shadow-lg">
              {hits.map((m) => (
                <button
                  key={m._id}
                  type="button"
                  onClick={() => pick(m)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-paper-100"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-ink-900">
                      {m.name}
                      {m.size && <span className="text-ink-400"> · {m.size}</span>}
                    </div>
                    <div className="font-mono text-[11.5px] text-ink-400">
                      {m.productId} · {qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} available
                    </div>
                  </div>
                  <span className="shrink-0 text-[12px] text-ink-500">{inrRate(m.purchasePrice)}</span>
                </button>
              ))}
            </div>
          )}
          {!selected && search.trim().length > 0 && hits.length === 0 && (
            <p className="mt-2 text-[12px] text-ink-400">No catalogue items match “{search.trim()}”.</p>
          )}
        </div>

        {selected && (
          <div className="border border-paper-200 p-3">
            <div className="text-[13.5px] font-medium text-ink-900">
              {selected.name}
              {selected.size && <span className="text-ink-400"> · {selected.size}</span>}
            </div>
            <div className="font-mono text-[11.5px] text-ink-400">
              {selected.productId} ·{" "}
              {qtyDual(selected.available, selected.unit, selected.name, selected.countedUnit, selected.countedUnitSize)} available · cost{" "}
              {inrRate(selected.purchasePrice)}
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormInput
                label={`Quantity (${selected.unit})`}
                type="number"
                min={0}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
              {takesPieces(selected.unit, selected.name) && (
                <FormInput label="Pieces (pc)" type="number" min={0} step={1} value={pieces} onChange={(e) => setPieces(e.target.value)} />
              )}
              <FormInput label="Cost rate (₹)" type="number" min={0} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
              <FormInput
                label="Reference / challan no."
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="e.g. Tax Invoice 345/2026-27"
              />
              <FormInput label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <FormTextarea
              label="Note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Reason for non-billable issue (optional)"
              className="mt-3"
            />
          </div>
        )}

        {error && <p className="text-[13px] text-neg">{error}</p>}
      </div>

      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Add issue"}
        </Button>
      </div>
    </Modal>
  );
}
