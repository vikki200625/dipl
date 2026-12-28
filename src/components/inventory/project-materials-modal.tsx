"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Search, Send } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { PiecesInput } from "@/components/ui/pieces-input";
import { usePermission } from "@/hooks/use-permission";
import { apiFetch, apiPatch, apiPost } from "@/hooks/use-api";
import { qtyDual } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";

interface Material {
  materialId: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  /** Asked for and not sent yet. */
  requested: number;
  /** The part of `requested` whose stock is already set aside for this project. */
  held: number;
  inTransit: number;
  delivered: number;
  complimentary: boolean;
  available: number;
  /** Expected (BOQ) quantity for this project, null when the item is not on the BOQ. */
  planned: number | null;
  asked: number | null;
  /** The part of `requested` beyond the expected quantity. */
  overBoq: number;
  requests: { id: string; quantity: number; reserved: boolean }[];
}
interface ProjectGroup {
  project: { _id: string; projectId: string; name: string };
  materials: Material[];
  pending: number;
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** What can go to this project now: stock set aside for it plus free stock. */
const sendable = (m: Material) => r4(m.held + m.available);

/**
 * Projects with their materials. For a pending request, choose how much to send now (as much
 * as stock allows is filled in); the rest stays pending. Any other row can be sent straight
 * from stock by typing a quantity. Once on their way, the delivery challan is generated and opened.
 */
export function ProjectMaterialsModal({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const router = useRouter();
  const canDispatch = usePermission("inventory.issue");
  const [groups, setGroups] = useState<ProjectGroup[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({}); // `${projectId}|${materialId}`
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [pieces, setPieces] = useState<Record<string, string>>({});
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
      setPieces({});
      setError("");
      setSearch("");
    }
  }

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  /** Typed quantity, or for a pending request as much of it as stock allows. */
  function qtyText(g: ProjectGroup, m: Material) {
    return qtys[`${g.project._id}|${m.materialId}`] ?? (m.requested > 0 ? String(Math.min(m.requested, sendable(m))) : "");
  }
  const piecesText = (g: ProjectGroup, m: Material) => pieces[`${g.project._id}|${m.materialId}`] ?? "";
  const sendQty = (g: ProjectGroup, m: Material) => Number(qtyText(g, m));

  async function dispatch(g: ProjectGroup) {
    const chosen = g.materials.filter((m) => picked[`${g.project._id}|${m.materialId}`]);
    if (chosen.length === 0) return setError("Tick at least one material to dispatch.");

    // Check every quantity before sending anything.
    for (const m of chosen) {
      const n = sendQty(g, m);
      if (!(n > 0)) return setError(`${m.name}: enter a quantity to send.`);
      if (parsePieces(piecesText(g, m)) === null) return setError(`${m.name}: ${PIECES_ERROR}.`);
      if (n > sendable(m)) return setError(`${m.name}: only ${qtyDual(sendable(m), m.unit, m.name, m.countedUnit, m.countedUnitSize)} in stock.`);
      if (m.requested > 0 && n > m.requested)
        return setError(`${m.name}: only ${qtyDual(m.requested, m.unit, m.name, m.countedUnit, m.countedUnitSize)} is pending.`);
    }

    setBusy(g.project._id);
    setError("");

    const fail = (msg: string) => {
      setBusy("");
      setQtys({});
      setPieces({});
      setPicked({});
      load();
      onChanged();
      setError(msg);
    };

    const days = new Set<string>();
    // Fill each material's quantity from its requests: stock already held for them first.
    const items = chosen
      .filter((m) => m.requests.length > 0)
      .flatMap((m) => {
        let left = sendQty(g, m);
        const parts: { id: string; quantity: number; pieces: string; together: string }[] = [];
        for (const r of [...m.requests].sort((a, b) => Number(b.reserved) - Number(a.reserved))) {
          const take = r4(Math.min(left, r.quantity));
          if (take <= 0) break;
          // One count for everything of this item going out now, even when it fills several requests.
          parts.push({ id: r.id, quantity: take, pieces: piecesText(g, m), together: m.materialId });
          left = r4(left - take);
        }
        return parts;
      });
    if (items.length > 0) {
      const res = await apiPatch("/api/dispatches/send", { items });
      if (res.success === false) return fail(res.error?.message ?? "Could not dispatch");
      if (res.data.failed.length > 0) {
        const f = res.data.failed[0] as { id: string; message: string };
        const m = chosen.find((c) => c.requests.some((r) => r.id === f.id));
        return fail(`${m?.name ?? "One item"}: ${f.message}.${res.data.sent > 0 ? " The other items were sent; open the challan from Challans." : ""}`);
      }
      days.add(res.data.day);
    }
    for (const m of chosen.filter((c) => c.requests.length === 0)) {
      const res = await apiPost(`/api/projects/${g.project._id}/dispatch`, {
        material: m.materialId,
        quantity: sendQty(g, m),
        pieces: piecesText(g, m),
        requestOnly: false,
      });
      if (res.success === false) return fail(`${m.name}: ${res.error?.message ?? "could not dispatch"}`);
      days.add(new Date(res.data.entry.date).toISOString().slice(0, 10));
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
                      <th className="th text-right">Pending</th>
                      <th className="th text-right">In transit</th>
                      <th className="th text-right">Delivered</th>
                      <th className="th text-right">In stock</th>
                      {canDispatch && <th className="th w-32 text-right">Send now</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {g.materials.map((m) => {
                      const key = `${g.project._id}|${m.materialId}`;
                      const canSend = sendable(m);
                      const short = m.requested > canSend;
                      const staysPending = r4(m.requested - (picked[key] ? sendQty(g, m) || 0 : 0));
                      return (
                        <tr key={key}>
                          <td className="td text-center">
                            {canDispatch && canSend > 0 && (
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
                          <td className="tdn text-ink-500">
                            {qtyDual(canSend, m.unit, m.name, m.countedUnit, m.countedUnitSize)}
                            {m.held > 0 && <div className="text-[11px] text-ink-400">{r4(m.held)} held for this project</div>}
                          </td>
                          {canDispatch && (
                            <td className="px-2 py-1.5 text-right">
                              {canSend > 0 ? (
                                <div className="flex items-center justify-end gap-1.5">
                                  <input
                                    type="number"
                                    min={0}
                                    max={m.requested > 0 ? Math.min(m.requested, canSend) : canSend}
                                    aria-label={`Quantity of ${m.name} to send`}
                                    placeholder="0"
                                    value={qtyText(g, m)}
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
                              {canSend > 0 && takesPieces(m.unit, m.name) && (
                                <div className="mt-1 flex justify-end">
                                  <PiecesInput
                                    name={m.name}
                                    value={piecesText(g, m)}
                                    onChange={(v) => setPieces((p) => ({ ...p, [key]: v }))}
                                    className="!w-20 !py-1"
                                  />
                                </div>
                              )}
                              {canSend > 0 && picked[key] && m.requested > 0 && staysPending > 0 && (
                                <div className="mt-1 text-[11px] text-warn whitespace-nowrap">
                                  {staysPending} {m.unit} will stay pending
                                </div>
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
