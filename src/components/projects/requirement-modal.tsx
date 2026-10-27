"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { AlertTriangle, Search, Trash2, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { inr, qty } from "@/lib/format";

export interface RequirementMaterial {
  productId: string; // the underlying Material _id (the 393-item catalogue, what dispatch actually moves)
  sku: string;
  name: string;
  unit: string;
  rate: number;
  category?: string;
}

// Full catalogue record for a material — fetched once so every suggestion can show
// everything about the item (category, make, model, size), not just its name and code.
interface CatalogDetail {
  category?: string;
  subCategory?: string;
  make?: string;
  modelNo?: string;
  size?: string;
  available: number;
}

interface Line {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  quantity: string;
  rate: string;
  /** extra material outside the expected list, supplied free of charge — its rate is not stored */
  complimentary?: boolean;
}

interface CatalogHit {
  _id: string;
  productId: string;
  name: string;
  unit: string;
  size?: string;
  available: number;
}

/**
 * "Add material requirement" — pick any number of this project's own
 * Expected Materials (nothing outside that list) and say how much of each is
 * needed. This only raises the requirement; it shows up on the Dispatches
 * page as "requested" (reserved off the material's quantityToDispatch) and
 * stock doesn't actually leave the warehouse until someone dispatches it from
 * there. Anything beyond quantityToDispatch is logged as a shortage on the
 * Procurement page.
 */
export function RequirementModal({
  open,
  onClose,
  projectId,
  materials,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  materials: RequirementMaterial[];
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [expectedDate, setExpectedDate] = useState("");
  const [catalog, setCatalog] = useState<Record<string, CatalogDetail>>({});
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  /* additional (complimentary) materials — searched across the whole catalogue */
  const [extraOpen, setExtraOpen] = useState(false);
  const [extraSearch, setExtraSearch] = useState("");
  const [extraHits, setExtraHits] = useState<CatalogHit[]>([]);

  useEffect(() => {
    const term = extraSearch.trim();
    if (!extraOpen || term.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      apiFetch(`/api/materials?limit=15&search=${encodeURIComponent(term)}`).then((j) => {
        if (live && j.success) setExtraHits(j.data);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [extraSearch, extraOpen]);

  useEffect(() => {
    if (!open) return;
    apiFetch("/api/materials?limit=500").then(
      (j) =>
        j.success &&
        setCatalog(
          Object.fromEntries(
            j.data.map((m: CatalogDetail & { _id: string }) => [
              m._id,
              { category: m.category, subCategory: m.subCategory, make: m.make, modelNo: m.modelNo, size: m.size, available: m.available },
            ])
          )
        )
    );
  }, [open]);

  // reset when the dialog is reopened
  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setLines([]);
      setExpectedDate("");
      setExtraOpen(false);
      setExtraSearch("");
      setExtraHits([]);
      setSearch("");
      setError("");
      setDropdownOpen(false);
    }
  }

  const q = search.trim().toLowerCase();
  const results = q
    ? materials.filter((m) => !lines.some((l) => l.productId === m.productId) && (m.name.toLowerCase().includes(q) || m.sku.toLowerCase().includes(q)))
    : materials.filter((m) => !lines.some((l) => l.productId === m.productId));

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setDropdownOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function addLine(m: RequirementMaterial) {
    setLines((prev) => [...prev, { productId: m.productId, sku: m.sku, name: m.name, unit: m.unit, quantity: "1", rate: String(m.rate || "") }]);
    setSearch("");
    setHighlighted(0);
    setError("");
    // stays open so the next material can be picked straight away
  }

  function addComplimentary(m: CatalogHit) {
    setLines((prev) =>
      prev.some((l) => l.productId === m._id)
        ? prev
        : [...prev, { productId: m._id, sku: m.productId, name: m.name, unit: m.unit, quantity: "1", rate: "0", complimentary: true }]
    );
    setExtraSearch("");
    setExtraHits([]);
    setError("");
  }

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function removeLine(i: number) {
    setLines((prev) => prev.filter((_, j) => j !== i));
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((h) => Math.min(h + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (results[highlighted]) addLine(results[highlighted]);
    } else if (e.key === "Escape") {
      setDropdownOpen(false);
    }
  }

  const total = useMemo(
    () => lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.rate) || 0), 0),
    [lines]
  );
  const shortCount = useMemo(
    () => lines.filter((l) => (Number(l.quantity) || 0) > (catalog[l.productId]?.available ?? 0)).length,
    [lines, catalog]
  );

  async function submitRequirement() {
    if (lines.length === 0) return setError("Add at least one material.");
    if (lines.some((l) => !(Number(l.quantity) > 0)))
      return setError("Every line needs a quantity above zero.");
    if (!expectedDate) return setError("Expected delivery date is required.");

    setSubmitting(true);
    setError("");
    let anyShort = false;
    for (const l of lines) {
      const res = await apiPost(`/api/projects/${projectId}/dispatch`, {
        material: l.productId,
        quantity: Number(l.quantity),
        requestOnly: true,
        expectedDate,
        // complimentary lines carry no cost at all; the others keep the cost typed here
        ...(l.complimentary ? { complimentary: true } : { rate: l.rate }),
      });
      if (res.success === false) {
        setSubmitting(false);
        return setError(`${l.name}: ${res.error?.message ?? "could not add"}`);
      }
      if (res.data?.short > 0) anyShort = true;
    }
    setSubmitting(false);
    onClose();
    // Whatever inventory couldn't cover is waiting under "Material shortage" on Procurement.
    router.push(anyShort ? "/procurement" : "/dispatches");
  }

  return (
    <Modal open={open} onClose={onClose} title="Add material requirement" maxWidth="max-w-3xl">
      <p className="text-[12.5px] text-ink-500 mb-4">
        Pick from this project&apos;s Expected Materials and set the cost. Anything else goes in as an additional
        material — supplied free, so no rate is stored for it.
      </p>

      {(
        <div className="space-y-4">
          {materials.length === 0 && (
            <p className="text-[13px] text-ink-400">
              No expected materials yet — add some from &ldquo;Expected materials&rdquo;, or add additional materials below.
            </p>
          )}
          {materials.length > 0 && <div className="relative" ref={boxRef}>
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              placeholder="Search material to add…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setHighlighted(0);
              }}
              onFocus={() => {
                setDropdownOpen(true);
                setHighlighted(0);
              }}
              onKeyDown={handleKeyDown}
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

            {dropdownOpen && results.length > 0 && (
              <div className="absolute z-10 mt-1 w-full max-h-96 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
                {results.map((m, i) => {
                  const detail = catalog[m.productId];
                  const specs = [detail?.make, detail?.modelNo, detail?.size].filter(Boolean).join(" · ");
                  return (
                    <button
                      key={m.productId}
                      type="button"
                      onClick={() => addLine(m)}
                      onMouseEnter={() => setHighlighted(i)}
                      className={clsx(
                        "w-full text-left px-3 py-2.5 flex items-center justify-between gap-3 transition-colors",
                        i === highlighted ? "bg-paper-200/80" : "hover:bg-paper-100"
                      )}
                    >
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-ink-900 truncate">{m.name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-ink-500">
                          <span className="font-mono text-ink-400">{m.sku}</span>
                          {(m.category || detail?.category) && <span>· {m.category || detail?.category}</span>}
                          {detail?.subCategory && <span>· {detail.subCategory}</span>}
                        </div>
                        {specs && <div className="mt-0.5 text-[11.5px] text-ink-500">{specs}</div>}
                        <div className="mt-0.5 text-[11px] text-ink-400">Unit: {m.unit}</div>
                      </div>
                      <div className="text-right shrink-0 text-[12px]">
                        <div className="tnum text-ink-700">{qty(detail?.available ?? 0, m.unit)} in stock</div>
                        <div className="tnum text-ink-500">{m.rate ? inr(m.rate) : "no rate"}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
            {dropdownOpen && search && results.length === 0 && (
              <div className="absolute z-10 mt-1 w-full card px-3 py-3 text-center text-[12.5px] text-ink-400 shadow-lg">
                No expected materials match “{search.trim()}”.
              </div>
            )}
          </div>}

          {/* Additional materials: any catalogue item, supplied free of charge */}
          <div className="border border-paper-200 p-3 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium text-ink-900">Additional materials</div>
                <p className="text-[11.5px] text-ink-500">Complimentary — added without a rate, so no cost is booked.</p>
              </div>
              <button type="button" onClick={() => setExtraOpen((o) => !o)} className="btn-ghost !px-2.5 !py-1 !text-[12px]">
                {extraOpen ? "Hide" : "Add additional material"}
              </button>
            </div>
            {extraOpen && (
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
                <input
                  type="text"
                  autoFocus
                  placeholder="Search the whole catalogue by name or code…"
                  value={extraSearch}
                  onChange={(e) => setExtraSearch(e.target.value)}
                  className="field !pl-8"
                />
                {extraSearch.trim().length >= 2 && extraHits.length > 0 && (
                  <div className="absolute z-10 mt-1 w-full max-h-56 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
                    {extraHits
                      .filter((h) => !lines.some((l) => l.productId === h._id))
                      .map((h) => (
                        <button
                          key={h._id}
                          type="button"
                          onClick={() => addComplimentary(h)}
                          className="w-full text-left px-3 py-2 flex items-center justify-between gap-3 hover:bg-paper-100"
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-ink-900 truncate">{h.name}</div>
                            <div className="text-[11.5px] text-ink-400 font-mono">
                              {h.productId}
                              {h.size && ` · ${h.size}`}
                            </div>
                          </div>
                          <div className="text-right shrink-0 text-[12px] tnum text-ink-700">{qty(h.available, h.unit)} in stock</div>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {lines.length === 0 ? (
            <p className="text-[12.5px] text-ink-400 text-center py-4 border border-dashed border-paper-300">
              Add materials to this requirement.
            </p>
          ) : (
            <div className="border border-paper-200 overflow-x-auto">
              <table className="w-full min-w-[480px]">
                <thead>
                  <tr>
                    <th className="th">Material</th>
                    <th className="th text-right">Stock</th>
                    <th className="th w-24 text-right">Qty</th>
                    <th className="th w-24 text-right">Rate</th>
                    <th className="th w-24 text-right">Amount</th>
                    <th className="th w-10" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const detail = catalog[l.productId];
                    const stockQty = detail?.available ?? 0;
                    const short = Math.max(0, (Number(l.quantity) || 0) - stockQty);
                    const specs = [detail?.category, detail?.make, detail?.modelNo, detail?.size].filter(Boolean).join(" · ");
                    return (
                    <tr key={l.productId}>
                      <td className="px-2 py-1.5">
                        <div className="flex items-center gap-1.5">
                          {short > 0 && (
                            <AlertTriangle
                              className="h-3.5 w-3.5 text-warn shrink-0"
                              aria-label={`Short by ${short} ${l.unit} — will need to be ordered`}
                            />
                          )}
                          <div>
                            <div className="text-[12.5px] text-ink-900">
                              {l.name}
                              {l.complimentary && <span className="ml-1.5 chip bg-paper-200 text-ink-600">Complimentary</span>}
                            </div>
                            <div className="text-[11px] text-ink-400 font-mono">{l.sku}</div>
                            {specs && <div className="text-[11px] text-ink-400">{specs}</div>}
                          </div>
                        </div>
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <div className="tnum text-[12.5px] text-ink-500">{qty(stockQty, l.unit)}</div>
                        {short > 0 && <div className="tnum text-[10.5px] font-semibold text-warn whitespace-nowrap">−{short} short</div>}
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min={0}
                          value={l.quantity}
                          onChange={(e) => updateLine(i, { quantity: e.target.value })}
                          className={clsx(
                            "field !py-1.5 !text-[12.5px] text-right",
                            !(Number(l.quantity) > 0) ? "!border-neg" : short > 0 && "!border-warn"
                          )}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        {l.complimentary ? (
                          <div className="text-right text-[12px] text-ink-400">Free</div>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={l.rate}
                            onChange={(e) => updateLine(i, { rate: e.target.value })}
                            className="field !py-1.5 !text-[12.5px] text-right"
                          />
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right tnum text-[12.5px] font-medium">
                        {inr((Number(l.quantity) || 0) * (Number(l.rate) || 0))}
                      </td>
                      <td className="px-1 py-1.5 text-center">
                        <button type="button" onClick={() => removeLine(i)} className="p-1.5 text-ink-400 hover:text-neg" aria-label={`Remove ${l.name}`}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="flex items-center justify-between px-3 py-2 border-t border-paper-200 text-[13px]">
                {shortCount > 0 ? (
                  <span className="inline-flex items-center gap-1.5 text-[12px] text-warn">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {shortCount} item{shortCount === 1 ? "" : "s"} short of current stock
                  </span>
                ) : (
                  <span />
                )}
                <span className="font-semibold text-ink-900 tnum">Total {inr(total)}</span>
              </div>
            </div>
          )}

          <div className="max-w-[220px]">
            <label htmlFor="requirement-expected-date" className="block text-[12.5px] font-medium text-ink-700 mb-1">
              Expected delivery date <span className="text-neg">*</span>
            </label>
            <input
              id="requirement-expected-date"
              type="date"
              value={expectedDate}
              onChange={(e) => setExpectedDate(e.target.value)}
              className={clsx("field", !expectedDate && "!border-neg")}
            />
          </div>

          {error && <p className="text-[12.5px] text-neg">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={submitRequirement} disabled={lines.length === 0 || !expectedDate || submitting}>
              {submitting ? "Adding…" : "Add requirement"}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
