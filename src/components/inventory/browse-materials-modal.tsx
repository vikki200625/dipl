"use client";

import { useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";
import { Search } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { apiFetchAll } from "@/hooks/use-api";
import { inrRate, qtyDual } from "@/lib/format";
import { matchesSearch } from "@/lib/search";
import type { MaterialOption } from "@/components/inventory/new-dispatch-modal";

/**
 * The whole material catalogue in one list: search or filter it, tick as many as
 * needed, and add them together. Ticks survive changing the search or filters.
 * Mount it only while it is open, so every opening starts fresh with current stock.
 */
export function BrowseMaterialsModal({
  addedIds,
  onClose,
  onAdd,
}: {
  /** materials already on the dispatch: shown ticked and locked */
  addedIds: string[];
  onClose: () => void;
  onAdd: (materials: MaterialOption[]) => void;
}) {
  const [materials, setMaterials] = useState<MaterialOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [inStockOnly, setInStockOnly] = useState(false);
  const [ticked, setTicked] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    // Sorted by code, which is unique, so no row is repeated or skipped between pages.
    apiFetchAll("/api/materials?sort=productId")
      .then((j) => {
        if (!live) return;
        if (j.success) setMaterials(j.data);
        else setError(j.error?.message ?? "Could not load materials.");
      })
      .catch(() => live && setError("Could not load materials. Check your connection and try again."))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, []);

  const categories = useMemo(
    () => [...new Set(materials.map((m) => m.category).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b)),
    [materials]
  );
  const shown = useMemo(
    () =>
      materials.filter(
        (m) =>
          (!category || m.category === category) &&
          (!inStockOnly || m.available > 0) &&
          matchesSearch([m.name, m.productId, m.size, m.make, m.modelNo], search)
      ),
    [materials, category, inStockOnly, search]
  );
  const added = new Set(addedIds);

  function toggle(id: string) {
    setTicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <Modal open onClose={onClose} title="Browse all items" maxWidth="max-w-2xl">
      <div className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              aria-label="Search all items"
              placeholder="Search name, code or size…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="field !pl-8"
            />
          </div>
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className="field sm:!w-52">
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between text-[12px] text-ink-500 tnum">
          <span>{loading ? "" : `${shown.length} of ${materials.length} items`}</span>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} className="h-4 w-4" />
            In stock only
          </label>
        </div>

        <div className="h-[45dvh] overflow-y-auto card divide-y divide-paper-200">
          {loading || error || shown.length === 0 ? (
            <p role="status" className={clsx("px-3 py-6 text-center text-[12.5px]", error ? "text-neg" : "text-ink-400")}>
              {loading ? "Loading items…" : error || "No items match."}
            </p>
          ) : (
            shown.map((m) => {
              const already = added.has(m._id);
              const on = already || ticked.has(m._id);
              return (
                <label
                  key={m._id}
                  className={clsx(
                    "px-3 py-2 flex items-center gap-3 transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_52px]",
                    already ? "opacity-50" : "cursor-pointer hover:bg-paper-100",
                    on && "bg-paper-100"
                  )}
                >
                  <input type="checkbox" checked={on} disabled={already} onChange={() => toggle(m._id)} className="h-4 w-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-ink-900 truncate">{m.name}</div>
                    <div className="text-[11.5px] text-ink-400">
                      {m.productId}
                      {m.size && ` · ${m.size}`}
                      {m.billingType === "non-billable" && " · Non-billable"}
                      {already && " · already added"}
                    </div>
                  </div>
                  <div className="text-right shrink-0 text-[12px]">
                    <div className={clsx("tnum", m.available > 0 ? "text-ink-700" : "text-neg")}>
                      {qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} avail.
                    </div>
                    <div className="tnum text-ink-500">{m.purchasePrice ? inrRate(m.purchasePrice) : "no rate"}</div>
                  </div>
                </label>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-[12.5px] text-ink-500 tnum" aria-live="polite">
            {ticked.size} selected
            {ticked.size > 0 && (
              <button type="button" onClick={() => setTicked(new Set())} className="link ml-2">
                Clear
              </button>
            )}
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => onAdd(materials.filter((m) => ticked.has(m._id)))} disabled={ticked.size === 0}>
              {ticked.size > 0 ? `Add ${ticked.size} item${ticked.size === 1 ? "" : "s"}` : "Add items"}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
