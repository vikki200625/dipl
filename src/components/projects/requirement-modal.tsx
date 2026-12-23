"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { AlertTriangle, Check, Search, Trash2, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch, apiFetchAll, apiPost } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, inrRate } from "@/lib/format";
import { matchesSearch } from "@/lib/search";

export interface RequirementMaterial {
  productId: string; // the underlying Material _id (the 393-item catalogue, what dispatch actually moves)
  sku: string;
  name: string;
  unit: string;
  rate: number;
  category?: string;
  size?: string;
  /** Default billing tag for this material. */
  billingType?: "billable" | "non-billable";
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
  /** Billable to the customer, or DIPL's own cost. */
  billingType: "billable" | "non-billable";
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
 * Procurement page. A line that goes over the BOQ, or isn't on it, is held for approval instead,
 * and only becomes "requested" once approved.
 */
export function RequirementModal({
  open,
  onClose,
  onSaved,
  projectId,
  materials,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
  projectId: string;
  materials: RequirementMaterial[];
}) {
  // Without sight of catalogue prices the rate is the stock's own; the server ignores a typed one.
  const canSetRate = usePermission("product.view");
  const [search, setSearch] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [expectedDate, setExpectedDate] = useState("");
  const [catalog, setCatalog] = useState<Record<string, CatalogDetail>>({});
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ raised: number; held: string[] } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  /* materials outside the BOQ — searched across the whole catalogue */
  const [extraOpen, setExtraOpen] = useState(false);
  const [extraSearch, setExtraSearch] = useState("");
  const [extraHits, setExtraHits] = useState<CatalogHit[]>([]);
  const [extraSearched, setExtraSearched] = useState("");

  useEffect(() => {
    const term = extraSearch.trim();
    if (!extraOpen || !term) return;
    let live = true;
    const t = setTimeout(() => {
      apiFetch(`/api/materials?limit=15&search=${encodeURIComponent(term)}`).then((j) => {
        if (!live) return;
        setExtraHits(j.success ? j.data : []);
        setExtraSearched(term);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [extraSearch, extraOpen]);

  // Roles without catalogue access (e.g. Project Manager) still raise requirements from the
  // project's own expected materials; only the whole-catalogue extra search is unavailable.
  const [catalogBlocked, setCatalogBlocked] = useState(false);
  useEffect(() => {
    if (!open) return;
    apiFetchAll("/api/materials").then((j) => {
      if (!j.success) {
        setCatalogBlocked(true);
        return;
      }
      setCatalog(
        Object.fromEntries(
          j.data.map((m: CatalogDetail & { _id: string }) => [
            m._id,
            { category: m.category, subCategory: m.subCategory, make: m.make, modelNo: m.modelNo, size: m.size, available: m.available },
          ])
        )
      );
    });
  }, [open]);

  // Expected (BOQ) quantity and what was already asked for, by item code — to warn on going over.
  const [boq, setBoq] = useState<Record<string, { planned: number; asked: number }> | null>(null);
  useEffect(() => {
    if (!open) return;
    apiFetch(`/api/projects/${projectId}/boq-usage`).then((j) => setBoq(j.success ? j.data : null));
  }, [open, projectId]);

  /** Shown while typing; the server makes the actual decision to hold the line for approval. */
  function overNote(l: Line) {
    const q = Number(l.quantity) || 0;
    if (!boq || q <= 0) return null;
    const u = boq[l.sku] ?? { planned: 0, asked: 0 };
    if (u.planned <= 0)
      return (
        <div className="mt-1 flex items-start gap-1 text-[11.5px] leading-snug text-neg" role="alert">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            <b>Not on this project&apos;s BOQ</b>
            {u.asked > 0 && ` (already asked ${u.asked})`}. Needs approval.
          </span>
        </div>
      );
    if (u.asked + q <= u.planned) return null;
    const over = Math.round((u.asked + q - u.planned) * 10000) / 10000;
    return (
      <div className="mt-1 flex items-start gap-1 text-[11.5px] leading-snug text-neg" role="alert">
        <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
        <span>
          Over the BOQ by <b>{over} {l.unit}</b>: expected {u.planned}, already asked {u.asked}, this request {q}. Needs approval.
        </span>
      </div>
    );
  }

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
      setResult(null);
    }
  }

  const results = materials.filter(
    (m) =>
      !lines.some((l) => l.productId === m.productId) &&
      matchesSearch(
        [m.name, m.sku, m.category, catalog[m.productId]?.size ?? m.size, catalog[m.productId]?.make, catalog[m.productId]?.modelNo],
        search,
      ),
  );

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setDropdownOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function addLine(m: RequirementMaterial) {
    setLines((prev) =>
      prev.some((l) => l.productId === m.productId)
        ? prev
        : [
            ...prev,
            {
              productId: m.productId,
              sku: m.sku,
              name: m.name,
              unit: m.unit,
              quantity: "1",
              rate: m.rate ? String(Math.round(m.rate * 100) / 100) : "",
              billingType: m.billingType === "non-billable" ? "non-billable" : "billable",
            },
          ]
    );
    setSearch("");
    setHighlighted(0);
    setError("");
    // stays open so the next material can be picked straight away
  }

  function addComplimentary(m: CatalogHit) {
    setLines((prev) =>
      prev.some((l) => l.productId === m._id)
        ? prev
        : [
            ...prev,
            { productId: m._id, sku: m.productId, name: m.name, unit: m.unit, quantity: "1", rate: "0", billingType: "non-billable" },
          ]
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

  // Total shown is the client-billable value; free lines contribute nothing to it.
  const total = useMemo(
    () =>
      lines.reduce(
        (s, l) => s + (l.billingType === "non-billable" ? 0 : (Number(l.quantity) || 0) * (Number(l.rate) || 0)),
        0,
      ),
    [lines]
  );

  async function submitRequirement() {
    if (lines.length === 0) return setError("Add at least one material.");
    if (lines.some((l) => !(Number(l.quantity) > 0)))
      return setError("Every line needs a quantity above zero.");
    if (!expectedDate) return setError("Expected delivery date is required.");

    setSubmitting(true);
    setError("");
    let raised = 0;
    const held: string[] = [];
    for (const [i, l] of lines.entries()) {
      const typedRate = Number(l.rate);
      const res = await apiPost(`/api/projects/${projectId}/dispatch`, {
        material: l.productId,
        quantity: Number(l.quantity),
        requestOnly: true,
        expectedDate,
        // Each line carries its own billing nature. A typed rate on a billable
        // line is honoured as the fallback price; non-billable lines take their
        // real stock cost server-side (they just aren't charged to the client).
        billingType: l.billingType,
        ...(l.billingType === "billable" && l.rate.trim() !== "" && Number.isFinite(typedRate) ? { rate: typedRate } : {}),
      });
      if (res.success === false) {
        setSubmitting(false);
        // Lines before this one are already saved: drop them so trying again can't ask for them twice.
        setLines(lines.slice(i));
        if (i > 0) onSaved?.();
        return setError(
          `${l.name}: ${res.error?.message ?? "could not add"}${i > 0 ? `. The ${i} line${i === 1 ? "" : "s"} above it went through.` : ""}`
        );
      }
      if (res.data?.needsApproval) held.push(l.name);
      else raised++;
    }
    setSubmitting(false);
    // Stay on the project and show a confirmation instead of navigating away.
    // Whatever inventory couldn't cover is quietly waiting under "Material shortage" on Procurement.
    setResult({ raised, held });
    onSaved?.();
  }

  if (result) {
    return (
      <Modal open={open} onClose={onClose} title={result.raised > 0 ? "Requirement raised" : "Sent for approval"} maxWidth="max-w-md">
        <div className="flex flex-col items-center text-center py-6">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-pos/10 text-pos">
            <Check className="h-7 w-7" strokeWidth={2.5} />
          </div>
          <h3 className="mt-4 text-[18px] font-serif text-ink-900">{result.raised > 0 ? "Requirement raised" : "Sent for approval"}</h3>
          <p className="mt-1.5 max-w-xs text-[13px] text-ink-500">
            {result.raised > 0
              ? `${result.raised} material${result.raised === 1 ? "" : "s"} requested for this project.`
              : "Nothing is counted as requested until it is approved."}
          </p>
          {result.held.length > 0 && (
            <div className="mt-4 w-full rounded-lg border border-neg/30 bg-neg/5 px-3 py-2 text-left text-[12.5px] text-neg" role="alert">
              Over or outside the BOQ, waiting for approval: {result.held.join(", ")}
            </div>
          )}
          <Button className="mt-6" onClick={onClose}>
            Done
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title="Add material requirement" maxWidth="max-w-3xl">
      <p className="text-[12.5px] text-ink-500 mb-4">
        Pick from this project&apos;s expected materials (BOQ). Anything over the BOQ or outside it goes to Team or
        Admin for approval first. Outside materials start as non-billable but can be changed line by line. A mixed requirement keeps its billable lines on the
        customer&apos;s bill and books the rest as DIPL cost.
      </p>

      {(
        <div className="space-y-4">
          {materials.length === 0 && (
            <p className="text-[13px] text-ink-400">
              This project has no expected materials yet. You can still request what you need below, for approval.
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
                  const detail = catalog[m.productId] ?? { size: m.size, category: m.category };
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
                        <div className="tnum text-ink-500">{m.rate ? inrRate(m.rate) : "no rate"}</div>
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

          {/* Outside the BOQ: any catalogue item, added without a rate */}
          <div className="border border-paper-200 p-3 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium text-ink-900">Not on the BOQ?</div>
                <p className="text-[11.5px] text-ink-500">Request any godown material. It needs approval, and is non-billable (DIPL&apos;s cost) unless you change it.</p>
              </div>
              <button type="button" onClick={() => setExtraOpen((o) => !o)} className="btn-ghost !px-2.5 !py-1 !text-[12px]">
                {extraOpen ? "Hide" : "Request material outside BOQ"}
              </button>
            </div>
            {extraOpen && catalogBlocked && (
              <p className="text-[12px] text-ink-500">
                Your role can&apos;t search the full catalogue. Ask the office to add the item to this project&apos;s expected materials, then pick it above.
              </p>
            )}
            {extraOpen && !catalogBlocked && (
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
                <input
                  type="text"
                  autoFocus
                  placeholder="Search godown items by name, size or code…"
                  value={extraSearch}
                  onChange={(e) => setExtraSearch(e.target.value)}
                  className="field !pl-8"
                />
                {extraSearch.trim().length > 0 && extraSearched === extraSearch.trim() && extraHits.length === 0 && (
                  <p className="mt-1.5 text-[12px] text-ink-400">No godown items match &ldquo;{extraSearch.trim()}&rdquo;.</p>
                )}
                {extraSearch.trim().length > 0 && extraHits.length > 0 && (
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
                            <div className="text-[13px] font-medium text-ink-900 truncate">
                              {h.name}
                              {h.size && <span className="font-normal text-ink-500"> · {h.size}</span>}
                            </div>
                            <div className="text-[11.5px] text-ink-400 font-mono">{h.productId}</div>
                          </div>
                          <div className={clsx("shrink-0 text-right text-[12px] tnum", h.available > 0 ? "text-ink-700" : "text-neg")}>
                            {h.available > 0 ? `${h.available} ${h.unit} in godown` : "Out of stock"}
                          </div>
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
            <div className="border border-paper-200">
              {/* Mobile: one stacked card per line so Qty / Rate / Amount / remove all fit. */}
              <div className="divide-y divide-paper-200 sm:hidden">
                {lines.map((l, i) => (
                  <div key={l.productId} className="p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] text-ink-900">
                          {l.name}
                          {l.billingType === "non-billable" && <Chip tone="green">Non-billable</Chip>}
                        </div>
                        <div className="text-[11px] text-ink-400 font-mono">{l.sku}</div>
                        {overNote(l)}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeLine(i)}
                        className="-mr-1 shrink-0 p-1.5 text-ink-400 hover:text-neg"
                        aria-label={`Remove ${l.name}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="mt-2.5 grid grid-cols-4 gap-2.5">
                      <label>
                        <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-ink-400">Qty</span>
                        <input
                          type="number"
                          min={0}
                          value={l.quantity}
                          onChange={(e) => updateLine(i, { quantity: e.target.value })}
                          className={clsx("field !py-2 !text-[13px] text-right", !(Number(l.quantity) > 0) && "!border-neg")}
                        />
                      </label>
                      <label>
                        <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-ink-400">Billing</span>
                        <select
                          className="field !py-2 !text-[12px]"
                          value={l.billingType}
                          onChange={(e) => updateLine(i, { billingType: e.target.value as "billable" | "non-billable" })}
                        >
                          <option value="billable">Billable</option>
                          <option value="non-billable">Non-billable</option>
                        </select>
                      </label>
                      <label>
                        <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-ink-400">Rate</span>
                        {l.billingType === "non-billable" ? (
                          <div className="field !py-2 !text-[13px] text-right text-ink-400">Free</div>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={l.rate}
                            readOnly={!canSetRate}
                            title={canSetRate ? undefined : "Priced from stock"}
                            onChange={(e) => updateLine(i, { rate: e.target.value })}
                            className="field !py-2 !text-[13px] text-right"
                          />
                        )}
                      </label>
                      <div className="text-right">
                        <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-ink-400">Amount</span>
                        <div className="tnum py-2 text-[13px] font-medium text-ink-900">
                          {l.billingType === "non-billable" ? (
                            <span className="text-ink-400">Free</span>
                          ) : (
                            inr((Number(l.quantity) || 0) * (Number(l.rate) || 0))
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Tablet / desktop: the compact table. */}
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full min-w-[560px]">
                  <thead>
                    <tr>
                      <th className="th">Material</th>
                      <th className="th w-24">Billing</th>
                      <th className="th w-24 text-right">Qty</th>
                      <th className="th w-24 text-right">Rate</th>
                      <th className="th w-24 text-right">Amount</th>
                      <th className="th w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, i) => {
                      const own = materials.find((m) => m.productId === l.productId);
                      const detail = catalog[l.productId] ?? (own ? { size: own.size, category: own.category } : undefined);
                      const specs = [detail?.category, detail?.make, detail?.modelNo, detail?.size].filter(Boolean).join(" · ");
                      return (
                        <tr key={l.productId}>
                          <td className="px-2 py-1.5">
                            <div>
                              <div className="text-[12.5px] text-ink-900">
                                {l.name}
                                {l.billingType === "non-billable" && <Chip tone="green">Non-billable</Chip>}
                              </div>
                              <div className="text-[11px] text-ink-400 font-mono">{l.sku}</div>
                              {specs && <div className="text-[11px] text-ink-400">{specs}</div>}
                              {overNote(l)}
                            </div>
                          </td>
                          <td className="px-2 py-1.5">
                            <select
                              className="field !py-1.5 !text-[12px]"
                              value={l.billingType}
                              onChange={(e) => updateLine(i, { billingType: e.target.value as "billable" | "non-billable" })}
                            >
                              <option value="billable">Billable</option>
                              <option value="non-billable">Non-billable</option>
                            </select>
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="number"
                              min={0}
                              value={l.quantity}
                              onChange={(e) => updateLine(i, { quantity: e.target.value })}
                              className={clsx("field !py-1.5 !text-[12.5px] text-right", !(Number(l.quantity) > 0) && "!border-neg")}
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            {l.billingType === "non-billable" ? (
                              <div className="text-right text-[12px] text-ink-400">Free</div>
                            ) : (
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                value={l.rate}
                            readOnly={!canSetRate}
                            title={canSetRate ? undefined : "Priced from stock"}
                                onChange={(e) => updateLine(i, { rate: e.target.value })}
                                className="field !py-1.5 !text-[12.5px] text-right"
                              />
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right tnum text-[12.5px] font-medium">
                            {l.billingType === "non-billable" ? (
                              <span className="text-ink-400">Free</span>
                            ) : (
                              inr((Number(l.quantity) || 0) * (Number(l.rate) || 0))
                            )}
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
              </div>

              <div className="flex items-center justify-end border-t border-paper-200 px-3 py-2 text-[13px]">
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

          {lines.some((l) => overNote(l)) && (
            <div className="flex items-start gap-2 rounded-lg border border-neg/30 bg-neg/5 px-3 py-2 text-[12.5px] text-neg" role="alert">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {lines.filter((l) => overNote(l)).length} item(s) are over this project&apos;s BOQ or not on it. They will be sent for
                approval, and count as requested only once approved.
              </span>
            </div>
          )}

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
