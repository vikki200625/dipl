"use client";

import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Search, Send, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { BrowseMaterialsModal } from "@/components/inventory/browse-materials-modal";
import { Button } from "@/components/ui/button";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { PiecesInput } from "@/components/ui/pieces-input";
import { apiFetch, apiFetchAll, apiPost } from "@/hooks/use-api";
import { inrRate, qtyDual, countedUnitOf, isMetreUnit } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";

interface ProjectOption {
  _id: string;
  projectId: string;
  name: string;
}

export interface MaterialOption {
  _id: string;
  productId: string;
  name: string;
  size?: string;
  category?: string;
  make?: string;
  modelNo?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  available: number; // quantityToDispatch — what's actually left to send out
  purchasePrice: number;
  billingType?: "billable" | "non-billable"; // catalogue marking — the default for a dispatched line
}

interface CartItem {
  material: MaterialOption;
  quantity: string;
  /** Pipe only: pieces, typed by hand beside the metres. */
  pieces?: string;
  entryUnit: "native" | "piece";
  billingType: "billable" | "non-billable";
  error?: string;
}

interface Draft {
  projectId: string;
  receiverName: string;
  receiverPhone: string;
  cart: { material: MaterialOption; quantity: string; pieces?: string; entryUnit: "native" | "piece"; billingType?: "billable" | "non-billable" }[];
}

const DRAFT_KEY = "dispatch-draft-v1";

/** Pipe is now entered in metres, with the pieces beside it. A draft saved earlier with "10 pieces" must come back as 60 Mtr, 10 pc. */
function pieceDraftToMetres(it: Draft["cart"][number]): Draft["cart"][number] {
  if (it.entryUnit !== "piece" || !isMetreUnit(it.material.unit)) return it;
  const n = Number(it.quantity);
  const metres = n > 0 ? String(Math.round(n * (it.material.countedUnitSize || 6) * 100) / 100) : it.quantity;
  return { ...it, entryUnit: "native", quantity: metres, pieces: Number.isInteger(n) && n > 0 ? String(n) : "" };
}

function loadDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    if (!d || !Array.isArray(d.cart) || d.cart.length === 0) return null;
    return { ...d, cart: d.cart.map(pieceDraftToMetres) };
  } catch {
    return null;
  }
}

function saveDraft(d: Draft) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  } catch {
    // storage unavailable — draft just won't persist
  }
}

function clearDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    // ignore
  }
}

/**
 * Dispatch one or more materials straight out of inventory to a project site
 * in a single flow — the real action, not a history view. Decrements each
 * material's available stock and logs a "dispatch" entry per line against
 * the chosen project.
 */
export function NewDispatchModal({
  open,
  onClose,
  onDispatched,
  initialProjectId,
  lockedProjectName,
}: {
  open: boolean;
  onClose: () => void;
  onDispatched: () => void;
  /** pre-selects the project, e.g. when opened from that project's own view */
  initialProjectId?: string;
  /** when set, the project is fixed — no picker shown, no "where to deliver" question */
  lockedProjectName?: string;
}) {
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState(initialProjectId ?? "");
  const [receiverName, setReceiverName] = useState("");
  const [receiverPhone, setReceiverPhone] = useState("");
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<MaterialOption[]>([]);
  /** The exact query `results` belongs to — until a fetch for the current query lands, we're still searching. */
  const [resultsFor, setResultsFor] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const [browsing, setBrowsing] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [draftNotice, setDraftNotice] = useState<Draft | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setProjectId(initialProjectId ?? "");
      setReceiverName("");
      setReceiverPhone("");
      setSearch("");
      setResults([]);
      setResultsFor("");
      setCart([]);
      setBrowsing(false);
      setError("");
      setConfirmingClose(false);
      setDraftNotice(loadDraft());
    }
  }

  useEffect(() => {
    if (!open) return;
    apiFetch("/api/projects?limit=200&sort=name").then((j) => j.success && setProjects(j.data));
  }, [open]);

  useEffect(() => {
    const query = search.trim();
    if (!query) {
      queueMicrotask(() => setResults([]));
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      // No result cap: fetch every match (the server ranks exact codes first and
      // pages at 500, so apiFetchAll walks all pages instead of a fixed limit=10).
      apiFetchAll(`/api/materials?search=${encodeURIComponent(query)}`)
        .then((j) => {
          // A newer keystroke superseded this request while it was in flight —
          // its (broader) rows must not overwrite the current query's results.
          if (cancelled) return;
          setResultsFor(query);
          if (j.success) {
            setResults(j.data);
            setHighlighted(0);
          } else {
            setResults([]);
          }
        })
        .catch(() => {
          if (!cancelled) setResultsFor(query);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [search]);

  const searching = search.trim() !== "" && resultsFor !== search.trim();

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setResults([]);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function resumeDraft(d: Draft) {
    if (!lockedProjectName) setProjectId(d.projectId);
    setReceiverName(d.receiverName);
    setReceiverPhone(d.receiverPhone);
    setCart(
      d.cart.map((it) => ({
        ...it,
        // Drafts saved before per-line billing existed: fall back to the catalogue marking.
        billingType: it.billingType ?? (it.material.billingType === "non-billable" ? "non-billable" : "billable"),
        error: undefined,
      })),
    );
    setDraftNotice(null);
  }

  function dismissDraft() {
    clearDraft();
    setDraftNotice(null);
  }

  function add(...materials: MaterialOption[]) {
    setSearch("");
    setResults([]);
    setResultsFor("");
    setError("");
    setCart((list) => {
      const fresh = materials.filter((m) => !list.some((it) => it.material._id === m._id));
      return [
        ...list,
        ...fresh.map((m): CartItem => ({
          material: m,
          quantity: "",
          entryUnit: countedUnitOf(m.unit, m.name, m.countedUnit, m.countedUnitSize) ? "piece" : "native",
          billingType: m.billingType === "non-billable" ? "non-billable" : "billable",
        })),
      ];
    });
  }

  function remove(id: string) {
    setCart((list) => list.filter((it) => it.material._id !== id));
  }

  function setQuantity(id: string, quantity: string) {
    setCart((list) => list.map((it) => (it.material._id === id ? { ...it, quantity, error: undefined } : it)));
  }

  function setPieces(id: string, pieces: string) {
    setCart((list) => list.map((it) => (it.material._id === id ? { ...it, pieces, error: undefined } : it)));
  }

  function setBilling(id: string, billingType: "billable" | "non-billable") {
    setCart((list) => list.map((it) => (it.material._id === id ? { ...it, billingType, error: undefined } : it)));
  }

  // Switching entry unit converts whatever's already typed, so the number keeps its meaning.
  function switchEntryUnit(id: string, next: "native" | "piece") {
    setCart((list) =>
      list.map((it) => {
        if (it.material._id !== id || it.entryUnit === next) return it;
        const counted = countedUnitOf(it.material.unit, it.material.name, it.material.countedUnit, it.material.countedUnitSize);
        const size = counted?.size ?? 1;
        const current = Number(it.quantity);
        const converted = current > 0 ? (next === "piece" ? current / size : current * size) : current;
        return { ...it, entryUnit: next, quantity: current > 0 ? String(Math.round(converted * 100) / 100) : it.quantity };
      })
    );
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
      if (results[highlighted]) add(results[highlighted]);
    } else if (e.key === "Escape") {
      setResults([]);
    }
  }

  // Anything worth asking about before closing — an in-progress project pick, receiver
  // details or a non-empty cart.
  function hasUnsavedWork() {
    return (!lockedProjectName && projectId !== (initialProjectId ?? "")) || !!receiverName || !!receiverPhone || cart.length > 0;
  }

  function requestClose() {
    if (sending) return;
    if (hasUnsavedWork()) {
      setConfirmingClose(true);
    } else {
      clearDraft();
      onClose();
    }
  }

  function discardAndClose() {
    clearDraft();
    setConfirmingClose(false);
    onClose();
  }

  function saveDraftAndClose() {
    saveDraft({
      projectId,
      receiverName,
      receiverPhone,
      cart: cart.map(({ material, quantity, pieces, entryUnit, billingType }) => ({ material, quantity, pieces, entryUnit, billingType })),
    });
    setConfirmingClose(false);
    onClose();
  }

  async function dispatch() {
    if (!projectId) return setError("Choose a project.");
    if (cart.length === 0) return setError("Add at least one material.");

    const stockQtyFor = (it: CartItem) => {
      const n = Number(it.quantity);
      const counted = countedUnitOf(it.material.unit, it.material.name, it.material.countedUnit, it.material.countedUnitSize);
      return it.entryUnit === "piece" ? n * (counted?.size ?? 1) : n;
    };

    if (cart.some((it) => parsePieces(it.pieces) === null)) {
      setCart((list) => list.map((it) => (parsePieces(it.pieces) === null ? { ...it, error: PIECES_ERROR } : it)));
      return setError("Fix the marked lines.");
    }
    const bad = cart.filter((it) => !(Number(it.quantity) > 0));
    if (bad.length > 0) {
      setCart((list) =>
        list.map((it) => (Number(it.quantity) > 0 ? it : { ...it, error: "Enter a quantity above zero" }))
      );
      return setError("Fix the highlighted quantities.");
    }

    setSending(true);
    setError("");

    const remaining: CartItem[] = [];
    let anySucceeded = false;
    for (const it of cart) {
      const res = await apiPost(`/api/projects/${projectId}/dispatch`, {
        material: it.material._id,
        quantity: stockQtyFor(it),
        pieces: it.pieces,
        billingType: it.billingType,
        receiverName: receiverName.trim() || undefined,
        receiverPhone: receiverPhone.trim() || undefined,
      });
      if (res.success === false) {
        remaining.push({ ...it, error: res.error?.message ?? "Could not dispatch this material." });
      } else {
        anySucceeded = true;
      }
    }

    setSending(false);
    setCart(remaining);
    if (anySucceeded) onDispatched();
    if (remaining.length === 0) {
      clearDraft();
      onClose();
    } else {
      setError(
        remaining.length === cart.length
          ? "Nothing could be dispatched — see the errors below."
          : `${cart.length - remaining.length} of ${cart.length} dispatched. Fix the rest below or remove them.`
      );
    }
  }

  if (confirmingClose) {
    return (
      <Modal open={open} onClose={() => setConfirmingClose(false)} title="Discard this dispatch?" maxWidth="max-w-sm">
        <p className="text-[13px] text-ink-600 mb-5">
          You have unsaved dispatch details. Save them as a draft to pick up later, or discard them for good.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmingClose(false)}>
            Keep editing
          </Button>
          <Button variant="secondary" onClick={discardAndClose} className="!text-neg">
            Discard
          </Button>
          <Button onClick={saveDraftAndClose}>Save draft</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={requestClose} title="Dispatch material" maxWidth="max-w-lg">
      <p className="text-[12.5px] text-ink-500 mb-4">
        Sends one or more materials straight out of inventory to a project site — stock is deducted immediately.
      </p>

      <div className="space-y-4">
        {draftNotice && (
          <div className="flex items-center justify-between gap-3 rounded border border-paper-300 bg-paper-100 px-3 py-2 text-[12.5px] text-ink-700">
            <span>
              You have a saved draft with {draftNotice.cart.length} material{draftNotice.cart.length === 1 ? "" : "s"}.
            </span>
            <div className="flex gap-2 shrink-0">
              <button type="button" onClick={() => resumeDraft(draftNotice)} className="font-medium text-ink-900 hover:underline">
                Resume
              </button>
              <button type="button" onClick={dismissDraft} className="text-ink-400 hover:text-neg">
                Discard
              </button>
            </div>
          </div>
        )}

        {lockedProjectName ? (
          <div className="rounded border border-paper-200 bg-paper-100/60 px-3 py-2 text-[13px] text-ink-700">
            Dispatching to <span className="font-medium text-ink-900">{lockedProjectName}</span>
          </div>
        ) : (
          <FormSelect label="Project" required value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Select project</option>
            {projects.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name}
              </option>
            ))}
          </FormSelect>
        )}

        <div className="grid grid-cols-2 gap-3">
          <FormInput
            label="Receiver name"
            placeholder="Who's receiving it at site"
            value={receiverName}
            onChange={(e) => setReceiverName(e.target.value)}
          />
          <FormInput
            label="Receiver phone"
            placeholder="Contact number"
            type="tel"
            value={receiverPhone}
            onChange={(e) => setReceiverPhone(e.target.value)}
          />
        </div>

        <div className="relative" ref={boxRef}>
          <div className="mb-1.5 flex items-center justify-between">
            <div className="label">Add material</div>
            <button type="button" onClick={() => setBrowsing(true)} className="link text-[12.5px]">
              Browse all items
            </button>
          </div>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              placeholder="Search material to add…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={handleKeyDown}
              className="field !pl-8"
            />
          </div>

          {results.length > 0 && (
            <div className="absolute z-10 mt-1 w-full max-h-64 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
              {results.map((m, i) => {
                const already = cart.some((it) => it.material._id === m._id);
                return (
                  <button
                    key={m._id}
                    type="button"
                    onClick={() => add(m)}
                    onMouseEnter={() => setHighlighted(i)}
                    disabled={already}
                    className={clsx(
                      "w-full text-left px-3 py-2 flex items-center justify-between gap-3 transition-colors",
                      already ? "opacity-40 cursor-default" : i === highlighted ? "bg-paper-200/80" : "hover:bg-paper-100"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-ink-900 truncate">{m.name}</div>
                      <div className="text-[11.5px] text-ink-400">
                        {m.productId}
                        {m.size && ` · ${m.size}`}
                        {m.billingType === "non-billable" && " · Non-billable"}
                        {already && " · already added"}
                      </div>
                    </div>
                    <div className="text-right shrink-0 text-[12px]">
                      <div className={clsx("tnum", m.available > 0 ? "text-ink-700" : "text-neg")}>{qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} avail.</div>
                      <div className="tnum text-ink-500">{m.purchasePrice ? inrRate(m.purchasePrice) : "no rate"}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          {searching && results.length === 0 && (
            <div className="absolute z-10 mt-1 w-full card px-3 py-3 text-center text-[12.5px] text-ink-400 shadow-lg">
              Searching…
            </div>
          )}
          {search.trim() && !searching && results.length === 0 && (
            <div className="absolute z-10 mt-1 w-full card px-3 py-3 text-center text-[12.5px] text-ink-400 shadow-lg">
              No materials match “{search.trim()}”.
            </div>
          )}
        </div>

        {cart.length > 0 && (
          <div className="space-y-2">
            <div className="label">
              {cart.length} material{cart.length === 1 ? "" : "s"} to dispatch
            </div>
            <div className="divide-y divide-paper-200 card">
              {cart.map((it) => (
                <div key={it.material._id} className="px-3 py-2.5 flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-ink-900 truncate">{it.material.name}</div>
                    <div className="text-[11.5px] text-ink-400">
                      {it.material.productId}
                      {it.material.size && ` · ${it.material.size}`}
                      <span className="ml-1 tnum">
                        · {qtyDual(it.material.available, it.material.unit, it.material.name, it.material.countedUnit, it.material.countedUnitSize)} available
                      </span>
                    </div>
                    <select
                      aria-label={`Billing type for ${it.material.name}`}
                      value={it.billingType}
                      onChange={(e) => setBilling(it.material._id, e.target.value as "billable" | "non-billable")}
                      className="field !w-32 !py-1 mt-1 text-[11.5px]"
                    >
                      <option value="billable">Billable</option>
                      <option value="non-billable">Non-billable</option>
                    </select>
                    {it.error && <p className="mt-1 text-[11.5px] text-neg">{it.error}</p>}
                  </div>

                  <div className="shrink-0 flex items-start gap-2">
                    {(() => {
                      const counted = countedUnitOf(it.material.unit, it.material.name, it.material.countedUnit, it.material.countedUnitSize);
                      if (!counted) return null;
                      return (
                        <div className="flex text-[10.5px] border border-paper-300 overflow-hidden self-center">
                          <button
                            type="button"
                            onClick={() => switchEntryUnit(it.material._id, "piece")}
                            className={clsx("px-1.5 py-0.5", it.entryUnit === "piece" ? "bg-ink-900 text-paper-50" : "bg-paper-50 text-ink-500")}
                          >
                            {counted.unit}
                          </button>
                          <button
                            type="button"
                            onClick={() => switchEntryUnit(it.material._id, "native")}
                            className={clsx("px-1.5 py-0.5", it.entryUnit === "native" ? "bg-ink-900 text-paper-50" : "bg-paper-50 text-ink-500")}
                          >
                            {it.material.unit}
                          </button>
                        </div>
                      );
                    })()}
                    <div className="flex flex-col items-end gap-1.5">
                    <span className="inline-flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      aria-label={`Quantity of ${it.material.name}${it.entryUnit === "piece" ? "" : ` in ${it.material.unit}`}`}
                      placeholder="0"
                      value={it.quantity}
                      onChange={(e) => setQuantity(it.material._id, e.target.value)}
                      className={clsx("field !w-24 text-right", it.error && it.error !== PIECES_ERROR && "!border-neg")}
                    />
                    {!countedUnitOf(it.material.unit, it.material.name, it.material.countedUnit, it.material.countedUnitSize) && (
                      <span className="w-7 text-[12px] text-ink-500">{it.material.unit}</span>
                    )}
                    </span>
                    {takesPieces(it.material.unit, it.material.name) && (
                      <PiecesInput name={it.material.name} value={it.pieces ?? ""} onChange={(v) => setPieces(it.material._id, v)} className={clsx("!w-24", it.error === PIECES_ERROR && "!border-neg")} />
                    )}
                    </div>
                    <button
                      type="button"
                      onClick={() => remove(it.material._id)}
                      className="text-ink-400 hover:text-neg p-1.5"
                      aria-label="Remove material"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && <p className="text-[12.5px] text-neg">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={requestClose}>
            {cart.length > 0 && cart.some((it) => it.error) ? "Close" : "Cancel"}
          </Button>
          <Button onClick={dispatch} disabled={sending || cart.length === 0}>
            <Send className="h-3.5 w-3.5" />
            {sending ? "Dispatching…" : cart.length > 1 ? `Dispatch ${cart.length} items` : "Dispatch"}
          </Button>
        </div>
      </div>

      {browsing && (
        <BrowseMaterialsModal
          addedIds={cart.map((it) => it.material._id)}
          onClose={() => setBrowsing(false)}
          onAdd={(materials) => {
            add(...materials);
            setBrowsing(false);
          }}
        />
      )}
    </Modal>
  );
}
