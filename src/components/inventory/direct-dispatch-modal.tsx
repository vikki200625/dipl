"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { Search, Send, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormSelect } from "@/components/ui/form-field";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { inrRate, qtyDual } from "@/lib/format";
import { matchesSearch } from "@/lib/search";

interface ProjectOption {
  _id: string;
  projectId: string;
  name: string;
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
  const [picked, setPicked] = useState<BoqMaterial | null>(null);
  const [quantity, setQuantity] = useState("");
  const [billingType, setBillingType] = useState<"billable" | "non-billable">("billable");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const [openedWith, setOpenedWith] = useState(false);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setProjectId("");
      setBoq([]);
      setSearch("");
      setPicked(null);
      setQuantity("");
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
    setPicked(null);
    setBillingType("billable");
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

  async function dispatch() {
    if (!projectId) return setError("Choose a project.");
    if (!picked) return setError("Choose a material.");
    const qtyNum = Number(quantity);
    if (!(qtyNum > 0)) return setError("Enter a quantity above zero.");

    setSending(true);
    setError("");
    const res = await apiPost(`/api/projects/${projectId}/dispatch`, { material: picked.productId, quantity: qtyNum, billingType });
    setSending(false);
    if (res.success === false) {
      setError(res.error?.message ?? "Could not dispatch the material.");
      return;
    }
    onDispatched();
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title="Direct dispatch" maxWidth="max-w-lg">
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
            <div className="label mb-1.5">Material</div>
            {picked ? (
              <div className="field flex items-center justify-between !py-1.5">
                <div className="min-w-0">
                  <span className="text-[13px] text-ink-900">
                    {picked.name}
                    {picked.size && <span className="text-ink-400"> · {picked.size}</span>}
                  </span>
                  <span className="ml-2 text-[11px] text-ink-400 tnum">
                    {qtyDual(picked.available, picked.unit, picked.name, picked.countedUnit, picked.countedUnitSize)} available
                  </span>
                </div>
                <button type="button" onClick={() => setPicked(null)} className="text-ink-400 hover:text-neg shrink-0" aria-label="Change material">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <>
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

                {search.trim() && boq.length > 0 && (
                  <p className="mt-1.5 text-[12px] text-ink-400 tnum">
                    {results.length} of {boq.length} materials match “{search.trim()}”
                  </p>
                )}

                {!loadingBoq && boq.length > 0 && (
                  <div className="mt-1 max-h-64 overflow-y-auto card divide-y divide-paper-200">
                    {results.length === 0 ? (
                      <p className="px-3 py-3 text-center text-[12.5px] text-ink-400">No materials match &ldquo;{search.trim()}&rdquo;.</p>
                    ) : (
                      results.map((m) => (
                        <button
                          key={m.productId}
                          type="button"
                          onClick={() => {
                            setPicked(m);
                            setBillingType(m.billingType === "non-billable" ? "non-billable" : "billable");
                            setQuantity("");
                            setError("");
                          }}
                          className="w-full text-left px-3 py-2 flex items-center justify-between gap-3 hover:bg-paper-100 transition-colors"
                        >
                          <div className="min-w-0">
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
                        </button>
                      ))
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {picked && (
          <div className="flex gap-4">
            <div className="relative w-32">
              <div className="label mb-1.5">Quantity</div>
              <input
                type="number"
                min={0}
                placeholder={picked.unit}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="field text-right"
                autoFocus
              />
            </div>
            <FormSelect
              label="Billing"
              value={billingType}
              onChange={(e) => setBillingType(e.target.value as "billable" | "non-billable")}
            >
              <option value="billable">Billable</option>
              <option value="non-billable">Non-billable</option>
            </FormSelect>
          </div>
        )}

        {error && <p className="text-[12.5px] text-neg">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={dispatch} disabled={sending}>
            <Send className="h-3.5 w-3.5" /> {sending ? "Dispatching…" : "Dispatch"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
