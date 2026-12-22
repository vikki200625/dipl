"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Search, Send } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { usePermission } from "@/hooks/use-permission";
import { apiFetch, apiPatch, apiPost } from "@/hooks/use-api";
import { qtyDual } from "@/lib/format";

interface Material {
  materialId: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  requested: number;
  inTransit: number;
  delivered: number;
  complimentary: boolean;
  available: number;
  /** Expected (BOQ) quantity for this project, null when the item is not on the BOQ. */
  planned: number | null;
  asked: number | null;
  /** The part of `requested` beyond the expected quantity. */
  overBoq: number;
  requests: { id: string; day: string; quantity: number }[];
}
interface ProjectGroup {
  project: { _id: string; projectId: string; name: string };
  materials: Material[];
  pending: number;
}

/**
 * Projects with their materials. Pending requests are sent as requested; any other
 * row can be sent straight from stock by typing a quantity. Once on their way, the
 * delivery challan is generated and opened.
 */
export function ProjectMaterialsModal({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const router = useRouter();
  const canDispatch = usePermission("inventory.issue");
  const [groups, setGroups] = useState<ProjectGroup[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({}); // `${projectId}|${materialId}`
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");

  const q = search.trim().toLowerCase();
  const shown = (groups ?? []).filter(
    (g) => !q || g.project.name.toLowerCase().startsWith(q) || g.project.projectId.toLowerCase().startsWith(q)
  );

  const load = useCallback(() => {
    apiFetch("/api/inventory/project-materials").then((j) => j.success && setGroups(j.data));
  }, []);

  // Start from a clean slate each time the dialog opens (adjusted during render, not in an effect).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPicked({});
      setQtys({});
      setError("");
      setSearch("");
    }
  }

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  async function dispatch(g: ProjectGroup) {
    const chosen = g.materials.filter((m) => picked[`${g.project._id}|${m.materialId}`]);
    if (chosen.length === 0) return setError("Tick at least one material to dispatch.");

    // Rows without a pending request go straight from stock — check every quantity before sending anything.
    for (const m of chosen) {
      if (m.requests.length > 0) continue;
      const n = Number(qtys[`${g.project._id}|${m.materialId}`]);
      if (!(n > 0)) return setError(`${m.name}: enter a quantity to send.`);
      if (n > m.available) return setError(`${m.name}: only ${qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} in stock.`);
    }

    setBusy(g.project._id);
    setError("");

    const fail = (m: Material, msg?: string) => {
      setBusy("");
      load();
      onChanged();
      setError(`${m.name}: ${msg ?? "could not dispatch"}`);
    };

    const days = new Set<string>();
    for (const m of chosen) {
      if (m.requests.length > 0) {
        for (const r of m.requests) {
          const res = await apiPatch(`/api/dispatches/${r.id}/send`, {});
          if (res.success === false) return fail(m, res.error?.message);
          days.add(r.day);
        }
      } else {
        const res = await apiPost(`/api/projects/${g.project._id}/dispatch`, {
          material: m.materialId,
          quantity: Number(qtys[`${g.project._id}|${m.materialId}`]),
          requestOnly: false,
        });
        if (res.success === false) return fail(m, res.error?.message);
        days.add(new Date(res.data.entry.date).toISOString().slice(0, 10));
      }
    }

    const challanIds: string[] = [];
    for (const day of days) {
      const res = await apiPost("/api/challans", { project: g.project._id, date: day });
      if (res.success !== false && res.data?._id) challanIds.push(res.data._id);
    }
    setBusy("");
    onChanged();
    onClose();
    router.push(challanIds.length === 1 ? `/challans/${challanIds[0]}` : "/challans");
  }

  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="Projects & their materials" maxWidth="max-w-4xl">
      {!groups ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-4 w-3/4 bg-paper-200 animate-pulse" />
          ))}
        </div>
      ) : groups.length === 0 ? (
        <p className="text-[13px] text-ink-400">No project has requested any material yet.</p>
      ) : (
        <div className="space-y-6">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
            <input
              id="project-materials-search"
              type="text"
              autoFocus
              placeholder="Search project by name or code…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="field !pl-8"
              aria-label="Search projects"
            />
          </div>
          {error && <p className="text-[13px] text-neg">{error}</p>}
          {shown.length === 0 && <p className="text-[13px] text-ink-400">No project matches “{search}”.</p>}
          {shown.map((g) => (
            <section key={g.project._id} className="border border-paper-200">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-paper-200">
                <div>
                  <div className="font-serif text-[18px] text-ink-900">{g.project.name}</div>
                  <div className="font-mono text-[11.5px] text-ink-400">{g.project.projectId}</div>
                </div>
                {canDispatch && (
                  <Button size="sm" onClick={() => dispatch(g)} disabled={busy === g.project._id}>
                    <Send className="h-3.5 w-3.5" /> {busy === g.project._id ? "Dispatching…" : "Dispatch selected & create challan"}
                  </Button>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px]">
                  <thead>
                    <tr>
                      <th className="th w-10" />
                      <th className="th">Material</th>
                      <th className="th text-right">Requested</th>
                      <th className="th text-right">In transit</th>
                      <th className="th text-right">Delivered</th>
                      <th className="th text-right">In stock</th>
                      {canDispatch && <th className="th w-32 text-right">Send now</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {g.materials.map((m) => {
                      const key = `${g.project._id}|${m.materialId}`;
                      const short = m.requested > m.available;
                      return (
                        <tr key={key}>
                          <td className="td text-center">
                            {canDispatch && (m.requested > 0 || m.available > 0) && (
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-ink-900"
                                checked={!!picked[key]}
                                onChange={(e) => setPicked((p) => ({ ...p, [key]: e.target.checked }))}
                                aria-label={`Dispatch ${m.name}`}
                              />
                            )}
                          </td>
                          <td className="td">
                            <div className="text-[13px] font-medium text-ink-900">
                              {m.name} {m.complimentary && <Chip tone="slate">Complimentary</Chip>}
                            </div>
                            <div className="font-mono text-[11px] text-ink-400">
                              {m.productId}
                              {m.size && ` · ${m.size}`}
                            </div>
                          </td>
                          <td className="tdn">
                            {m.requested > 0 ? (
                              <span className="inline-flex items-center gap-1">
                                {short && <AlertTriangle className="h-3.5 w-3.5 text-warn" aria-label="More than in stock" />}
                                {m.overBoq > 0 ? (
                                  <span
                                    title={`${m.overBoq} over the BOQ: expected ${m.planned}, asked ${m.asked} in all`}
                                  >
                                    {m.requested - m.overBoq}
                                    <span className="font-semibold text-neg">+{m.overBoq}</span> {m.unit}
                                    <span className="ml-1 text-[11px] text-neg">over BOQ</span>
                                  </span>
                                ) : (
                                  qtyDual(m.requested, m.unit, m.name, m.countedUnit, m.countedUnitSize)
                                )}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="tdn">{m.inTransit > 0 ? qtyDual(m.inTransit, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}</td>
                          <td className="tdn">{m.delivered > 0 ? qtyDual(m.delivered, m.unit, m.name, m.countedUnit, m.countedUnitSize) : "—"}</td>
                          <td className="tdn text-ink-500">{qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)}</td>
                          {canDispatch && (
                            <td className="px-2 py-1.5 text-right">
                              {m.requested > 0 ? (
                                <span className="text-[12px] text-ink-500">As requested</span>
                              ) : m.available > 0 ? (
                                <div className="flex items-center justify-end gap-1.5">
                                  <input
                                    type="number"
                                    min={0}
                                    max={m.available}
                                    aria-label={`Quantity of ${m.name} to send`}
                                    placeholder="0"
                                    value={qtys[key] ?? ""}
                                    onChange={(e) => {
                                      const v = e.target.value;
                                      setQtys((q) => ({ ...q, [key]: v }));
                                      setPicked((p) => ({ ...p, [key]: Number(v) > 0 }));
                                    }}
                                    className="field !py-1 !px-2 w-20 text-right"
                                  />
                                  <span className="text-[11px] text-ink-400 w-7 text-left">{m.unit}</span>
                                </div>
                              ) : (
                                <span className="text-[12px] text-ink-400">No stock</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}
