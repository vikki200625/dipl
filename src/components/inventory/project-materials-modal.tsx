"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Send } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { usePermission } from "@/hooks/use-permission";
import { apiFetch, apiPatch, apiPost } from "@/hooks/use-api";
import { qty } from "@/lib/format";

interface Material {
  materialId: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  requested: number;
  inTransit: number;
  delivered: number;
  complimentary: boolean;
  available: number;
  requests: { id: string; day: string; quantity: number }[];
}
interface ProjectGroup {
  project: { _id: string; projectId: string; name: string };
  materials: Material[];
  pending: number;
}

/**
 * Projects with their requested materials. Requested items can be dispatched
 * from here; once they are on their way the delivery challan is generated and opened.
 */
export function ProjectMaterialsModal({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const router = useRouter();
  const canDispatch = usePermission("inventory.issue");
  const [groups, setGroups] = useState<ProjectGroup[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({}); // `${projectId}|${materialId}`
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    apiFetch("/api/inventory/project-materials").then((j) => j.success && setGroups(j.data));
  }, []);

  useEffect(() => {
    if (!open) return;
    setPicked({});
    setError("");
    load();
  }, [open, load]);

  async function dispatch(g: ProjectGroup) {
    const chosen = g.materials.filter((m) => picked[`${g.project._id}|${m.materialId}`] && m.requests.length > 0);
    if (chosen.length === 0) return setError("Tick at least one requested material to dispatch.");
    setBusy(g.project._id);
    setError("");

    const days = new Set<string>();
    for (const m of chosen) {
      for (const r of m.requests) {
        const res = await apiPatch(`/api/dispatches/${r.id}/send`, {});
        if (res.success === false) {
          setBusy("");
          load();
          onChanged();
          return setError(`${m.name}: ${res.error?.message ?? "could not dispatch"}`);
        }
        days.add(r.day);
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
          {error && <p className="text-[13px] text-neg">{error}</p>}
          {groups.map((g) => (
            <section key={g.project._id} className="border border-paper-200">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-paper-200">
                <div>
                  <div className="font-serif text-[18px] text-ink-900">{g.project.name}</div>
                  <div className="font-mono text-[11.5px] text-ink-400">{g.project.projectId}</div>
                </div>
                {canDispatch && g.pending > 0 && (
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
                    </tr>
                  </thead>
                  <tbody>
                    {g.materials.map((m) => {
                      const key = `${g.project._id}|${m.materialId}`;
                      const short = m.requested > m.available;
                      return (
                        <tr key={key}>
                          <td className="td text-center">
                            {canDispatch && m.requested > 0 && (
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
                                {qty(m.requested, m.unit)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="tdn">{m.inTransit > 0 ? qty(m.inTransit, m.unit) : "—"}</td>
                          <td className="tdn">{m.delivered > 0 ? qty(m.delivered, m.unit) : "—"}</td>
                          <td className="tdn text-ink-500">{qty(m.available, m.unit)}</td>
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
