"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { Search, Send, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormSelect } from "@/components/ui/form-field";
import { PiecesInput } from "@/components/ui/pieces-input";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { inrRate, qtyDual } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { matchesSearch } from "@/lib/search";

interface ProjectOption {
  _id: string;
  projectId: string;
  name: string;
}

interface PickedLine {
  m: BoqMaterial;
  quantity: string;
  /** Pipe only: pieces, typed by hand beside the metres. */
  pieces?: string;
  billingType: "billable" | "non-billable";
  error?: string;
}

interface BoqMaterial {
  productId: string; // Material/Product _id — what dispatch actually moves
  sku: string;
  name: string;
  size?: string;
  unit: string;
  rate: number;
  available: number;
  countedUnit?: string;
  countedUnitSize?: number;
  billingType?: "billable" | "non-billable";
}

/**
 * Direct dispatch, straight out of inventory to a project site: pick the
 * project first, then choose from that project's own Expected Materials
 * (BOQ) — nothing outside that list — and send it. Lands as "in transit";
 * the project marks it arrived from its own page once it reaches site.
 */
export function DirectDispatchModal({ open, onClose, onDispatched }: { open: boolean; onClose: () => void; onDispatched: () => void }) {
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState("");
  const [boq, setBoq] = useState<BoqMaterial[]>([]);
  const [loadingBoq, setLoadingBoq] = useState(false);
  const [search, setSearch] = useState("");
  // Everything ticked so far — each with its own quantity and billing, sent together.
  const [picked, setPicked] = useState<PickedLine[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setProjectId("");
      setBoq([]);
      setSearch("");
      setPicked([]);
      setError("");
    }
  }

  useEffect(() => {
    if (!open) return;
    apiFetch("/api/projects?limit=200&sort=name").then((j) => j.success && setProjects(j.data));
  }, [open]);

  // Reset selection state the moment a different project is chosen (render-phase, not an effect).
  const [boqForProject, setBoqForProject] = useState("");
  if (projectId !== boqForProject) {
    setBoqForProject(projectId);
    setPicked([]);
    setSearch("");
    setError("");
    setBoq([]);
    setLoadingBoq(!!projectId);
  }

  useEffect(() => {
    if (!projectId) return;
    let live = true;
    apiFetch(`/api/projects/${projectId}/materials`).then((j) => {
      if (!live) return;
      setLoadingBoq(false);
      if (!j.success) return;
      type Row = {
        product: {
          _id: string;
          sku: string;
          name: string;
          size?: string;
          unit: string;
          purchasePrice: number;
          available: number;
          source: string;
          countedUnit?: string;
          countedUnitSize?: number;
          billingType?: string;
        };
      };
      setBoq(
        (j.data as Row[])
          .filter((r) => r.product.source === "material")
          .map((r) => ({
            productId: r.product._id,
            sku: r.product.sku,
            name: r.product.name,
            size: r.product.size,
            unit: r.product.unit,
            rate: r.product.purchasePrice,
            available: r.product.available,
            countedUnit: r.product.countedUnit,
            countedUnitSize: r.product.countedUnitSize,
            billingType: r.product.billingType === "non-billable" ? "non-billable" : "billable",
          }))
      );
    });
    return () => {
      live = false;
    };
  }, [projectId]);

  // Contains per token, not prefix-only: "Equal Tee", "Tee" and "030" must all
  // find CPVC-030 / "CPVC Equal Tee", which startsWith on a whole field never would.
  const results = boq.filter((m) => matchesSearch([m.name, m.sku, m.size], search));

  const isPicked = (id: string) => picked.some((p) => p.m.productId === id);
  const toggle = (m: BoqMaterial) =>
    setPicked((cur) =>
      cur.some((p) => p.m.productId === m.productId)
        ? cur.filter((p) => p.m.productId !== m.productId)
        : [...cur, { m, quantity: "", billingType: m.billingType === "non-billable" ? "non-billable" : "billable" }]
    );
  const patchLine = (id: string, patch: Partial<PickedLine>) =>
    setPicked((cur) => cur.map((p) => (p.m.productId === id ? { ...p, ...patch, error: undefined } : p)));
  const allShownPicked = results.length > 0 && results.every((m) => isPicked(m.productId));
  const toggleAllShown = () =>
    setPicked((cur) => {
      if (allShownPicked) return cur.filter((p) => !results.some((m) => m.productId === p.m.productId));
      const add = results
        .filter((m) => !cur.some((p) => p.m.productId === m.productId))
        .map((m): PickedLine => ({ m, quantity: "", billingType: m.billingType === "non-billable" ? "non-billable" : "billable" }));
      return [...cur, ...add];
    });

  async function dispatch() {
    if (!projectId) return setError("Choose a project.");
    if (picked.length === 0) return setError("Tick at least one material.");
    const bad = picked.find((p) => !(Number(p.quantity) > 0));
    if (bad) return setError(`Enter a quantity above zero for ${bad.m.name}.`);

    const badPieces = picked.find((p) => parsePieces(p.pieces) === null);
    if (badPieces) return setError(`${badPieces.m.name}: ${PIECES_ERROR}.`);

    setSending(true);
    setError("");
    // One request per item, in the order ticked; whatever fails stays on screen with its reason.
    const failed: PickedLine[] = [];
    for (const line of picked) {
      const res = await apiPost(`/api/projects/${projectId}/dispatch`, {
        material: line.m.productId,
        quantity: Number(line.quantity),
        pieces: line.pieces,
        billingType: line.billingType,
      });
      if (res.success === false) failed.push({ ...line, error: res.error?.message ?? "Could not dispatch this item." });
    }
    setSending(false);
    if (failed.length < picked.length) onDispatched();
    if (failed.length === 0) {
      onClose();
      return;
    }
    setPicked(failed);
    setError(`${picked.length - failed.length} sent. ${failed.length} not sent — see the reason under each item.`);
  }

  return (
    <Modal open={open} onClose={onClose} title="Direct dispatch" maxWidth="max-w-2xl">
      <p className="text-[12.5px] text-ink-500 mb-4">
        Sends material straight out of inventory to a project site — stock leaves immediately. Only materials already
        on that project&apos;s Expected Materials (BOQ) can be picked here.
      </p>

      <div className="space-y-4">
        <FormSelect label="Project" required value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">Select project</option>
          {projects.map((p) => (
            <option key={p._id} value={p._id}>
              {p.name}
            </option>
          ))}
        </FormSelect>

        {projectId && (
          <div className="relative">
            <div className="label mb-1.5">Materials — tick as many as you need</div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
              <input
                type="text"
                placeholder={loadingBoq ? "Loading expected materials…" : "Search this project's BOQ…"}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                disabled={loadingBoq}
                className="field !pl-8"
              />
            </div>

            {!loadingBoq && boq.length === 0 && (
              <p className="mt-2 text-[12.5px] text-ink-400">
                This project has no Expected Materials yet — add some from its own page first.
              </p>
            )}

            {boq.length > 0 && (
              <div className="mt-1.5 flex items-center justify-between text-[12px] text-ink-400 tnum">
                <span>{search.trim() ? `${results.length} of ${boq.length} materials match “${search.trim()}”` : `${boq.length} materials`}</span>
                {results.length > 0 && (
                  <button type="button" onClick={toggleAllShown} className="link">
                    {allShownPicked ? "Untick all shown" : "Tick all shown"}
                  </button>
                )}
              </div>
            )}

            {!loadingBoq && boq.length > 0 && (
              <div className="mt-1 max-h-64 overflow-y-auto card divide-y divide-paper-200">
                {results.length === 0 ? (
                  <p className="px-3 py-3 text-center text-[12.5px] text-ink-400">No materials match &ldquo;{search.trim()}&rdquo;.</p>
                ) : (
                  results.map((m) => (
                    <label
                      key={m.productId}
                      className={clsx(
                        "w-full text-left px-3 py-2 flex items-center gap-3 cursor-pointer hover:bg-paper-100 transition-colors",
                        isPicked(m.productId) && "bg-paper-100"
                      )}
                    >
                      <input type="checkbox" checked={isPicked(m.productId)} onChange={() => toggle(m)} className="h-4 w-4 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-ink-900 truncate">{m.name}</div>
                        <div className="text-[11.5px] text-ink-400 font-mono">
                          {m.sku}
                          {m.size && <span className="font-sans"> · {m.size}</span>}
                        </div>
                      </div>
                      <div className="text-right shrink-0 text-[12px]">
                        <div className={clsx("tnum", m.available > 0 ? "text-ink-700" : "text-neg")}>
                          {qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} avail.
                        </div>
                        <div className="tnum text-ink-500">{m.rate ? inrRate(m.rate) : "no rate"}</div>
                      </div>
                    </label>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {picked.length > 0 && (
          <div>
            <div className="label mb-1.5">To send ({picked.length})</div>
            <div className="max-h-64 overflow-y-auto card divide-y divide-paper-200">
              {picked.map((p) => (
                <div key={p.m.productId} className="px-3 py-2">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-ink-900 truncate">
                        {p.m.name}
                        {p.m.size && <span className="font-normal text-ink-400"> · {p.m.size}</span>}
                      </div>
                      <div className="text-[11px] text-ink-400 tnum">
                        {qtyDual(p.m.available, p.m.unit, p.m.name, p.m.countedUnit, p.m.countedUnitSize)} available
                      </div>
                    </div>
                    <input
                      type="number"
                      min={0}
                      placeholder={p.m.unit}
                      value={p.quantity}
                      onChange={(e) => patchLine(p.m.productId, { quantity: e.target.value })}
                      className="field !w-24 text-right"
                      aria-label={`Quantity of ${p.m.name}`}
                    />
                    {takesPieces(p.m.unit, p.m.name) && (
                      <PiecesInput name={p.m.name} value={p.pieces ?? ""} onChange={(v) => patchLine(p.m.productId, { pieces: v })} />
                    )}
                    <select
                      value={p.billingType}
                      onChange={(e) => patchLine(p.m.productId, { billingType: e.target.value as "billable" | "non-billable" })}
                      className="field !w-32"
                      aria-label={`Billing of ${p.m.name}`}
                    >
                      <option value="billable">Billable</option>
                      <option value="non-billable">Non-billable</option>
                    </select>
                    <button type="button" onClick={() => toggle(p.m)} className="text-ink-400 hover:text-neg shrink-0" aria-label={`Remove ${p.m.name}`}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {p.error && <p className="mt-1 text-[12px] text-neg">{p.error}</p>}
                </div>
              ))}
            </div>
          </div>
        )}

        {error && <p className="text-[12.5px] text-neg">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={dispatch} disabled={sending}>
            <Send className="h-3.5 w-3.5" /> {sending ? "Dispatching…" : picked.length > 1 ? `Dispatch ${picked.length} items` : "Dispatch"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
