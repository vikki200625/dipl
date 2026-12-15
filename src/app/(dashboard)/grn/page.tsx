"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClipboardCheck, FilePlus } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { usePermission } from "@/hooks/use-permission";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { ordinal, shortDate } from "@/lib/format";

interface ProjectRef {
  projectId: string;
  name: string;
}
interface MadeGrn {
  _id: string;
  grnNo: string;
  sequence: number;
  days: string[];
  createdAt: string;
  project: ProjectRef | null;
  lines: number;
  quantity: number;
}
interface PendingLot {
  key: string;
  day: string;
  challanNo: string | null;
  lines: number;
  quantity: number;
}
interface Pending {
  project: ProjectRef | null;
  projectId: string;
  lots: PendingLot[];
  days: string[];
  from: string;
  to: string;
  lines: number;
  quantity: number;
}

function dayRange(from: string, to: string) {
  return from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`;
}

export default function GrnPage() {
  const router = useRouter();
  const canGenerate = usePermission("goods_receipt.create");
  const [data, setData] = useState<{ grns: MadeGrn[]; pending: Pending[] } | null>(null);
  const [picker, setPicker] = useState<Pending | null>(null);
  const [selectedLots, setSelectedLots] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    apiFetch("/api/grns").then((j) => j.success && setData(j.data));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openPicker(p: Pending) {
    setPicker(p);
    setSelectedLots([]);
    setError("");
  }

  async function createGrn() {
    if (!picker) return;
    setCreating(true);
    setError("");
    const res = await apiPost("/api/grns", { project: picker.projectId, lots: selectedLots });
    setCreating(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not create the GRN.");
    router.push(`/grn/${res.data._id}`);
  }

  return (
    <div className="space-y-10">
      <PageHeader
        kicker="Projects · goods received"
        title="Goods received notes"
        description="A GRN summarises, challan by challan, the material a project's site has received — minus anything transferred out to another project or back to inventory. Each new GRN picks up the deliveries and transfers since the last one."
      />

      {error && <p className="text-[13px] text-neg">{error}</p>}

      <section>
        <SectionHeader
          title="Ready to generate"
          description={
            data
              ? data.pending.length
                ? `${data.pending.length} project${data.pending.length === 1 ? "" : "s"} with deliveries or transfers not on a GRN yet`
                : "Every delivery and transfer-out is already on a GRN."
              : "Loading…"
          }
        />
        {data && data.pending.length > 0 && (
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Project</th>
                    <th className="th">Period</th>
                    <th className="th text-right">Challans</th>
                    <th className="th text-right">Items</th>
                    <th className="th text-right">Qty</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody>
                  {data.pending.map((p) => (
                    <tr key={p.projectId}>
                      <td className="td">
                        <span className="font-mono text-[12px] text-ink-500">{p.project?.projectId}</span> {p.project?.name}
                      </td>
                      <td className="td whitespace-nowrap">{dayRange(p.from, p.to)}</td>
                      <td className="tdn">{p.lots.length}</td>
                      <td className="tdn">{p.lines}</td>
                      <td className="tdn">{p.quantity.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>
                      <td className="td text-right">
                        {canGenerate && (
                          <Button size="sm" variant="secondary" onClick={() => openPicker(p)}>
                            <FilePlus className="h-3.5 w-3.5" />{" "}
                            {data.grns.some((g) => String((g.project as unknown as { _id?: unknown })?._id ?? g.project) === p.projectId)
                              ? "Add GRN part"
                              : "Create GRN"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      <section>
        <SectionHeader
          title="Generated GRNs"
          description={data ? (data.grns.length ? `${data.grns.length} GRN${data.grns.length === 1 ? "" : "s"}` : "No GRNs generated yet.") : "Loading…"}
        />
        {data && data.grns.length > 0 && (
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">GRN</th>
                    <th className="th">Project</th>
                    <th className="th">Covers</th>
                    <th className="th text-right">Items</th>
                    <th className="th text-right">Qty</th>
                    <th className="th">Generated</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody>
                  {data.grns.map((g) => (
                    <tr key={g._id} className="hover:bg-paper-100/80 transition-colors">
                      <td className="td whitespace-nowrap">
                        <span className="font-mono text-[12px]">{g.grnNo}</span>{" "}
                        <span className="text-ink-400 text-[12px]">· {ordinal(g.sequence)}</span>
                      </td>
                      <td className="td">{g.project?.name ?? "—"}</td>
                      <td className="td whitespace-nowrap text-ink-500">
                        {dayRange(g.days[0], g.days[g.days.length - 1])} · {g.days.length} day{g.days.length === 1 ? "" : "s"}
                      </td>
                      <td className="tdn">{g.lines}</td>
                      <td className="tdn">{g.quantity.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>
                      <td className="td whitespace-nowrap">{shortDate(g.createdAt)}</td>
                      <td className="td text-right">
                        <Link href={`/grn/${g._id}`} className="link text-[12.5px] inline-flex items-center gap-1">
                          <ClipboardCheck className="h-3.5 w-3.5" /> View
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {picker && (
        <Modal open onClose={() => !creating && setPicker(null)} title={`Create GRN — ${picker.project?.name ?? picker.projectId}`} maxWidth="max-w-2xl">
          <div className="space-y-4">
            <p className="text-[13px] text-ink-500">
              Tick the challans to put on this GRN — any dates, in any order. Anything left unticked stays ready for the next GRN.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => setSelectedLots(picker.lots.map((l) => l.key))}>
                Select all remaining
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setSelectedLots([])}>
                Clear
              </Button>
              <span className="ml-auto text-[12px] text-ink-400 tnum">
                {selectedLots.length} of {picker.lots.length} selected
              </span>
            </div>
            <div className="max-h-80 divide-y divide-paper-200 overflow-y-auto border border-paper-200">
              {picker.lots.map((lot) => {
                const checked = selectedLots.includes(lot.key);
                return (
                  <label key={lot.key} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-paper-100">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedLots((prev) => (e.target.checked ? [...prev, lot.key] : prev.filter((k) => k !== lot.key)))
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink-900">{lot.challanNo ?? "—"}</span>
                      <span className="block text-[11.5px] text-ink-400">
                        {shortDate(lot.day)} · {lot.lines} item{lot.lines === 1 ? "" : "s"}
                      </span>
                    </span>
                    <span className="tnum text-[13px]">{lot.quantity.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</span>
                  </label>
                );
              })}
              {picker.lots.length === 0 && <p className="px-3 py-3 text-center text-[12.5px] text-ink-400">No un-GRNed challans left for this project.</p>}
            </div>
            {error && <p className="text-[13px] text-neg">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPicker(null)} disabled={creating}>
                Cancel
              </Button>
              <Button onClick={createGrn} disabled={creating || selectedLots.length === 0}>
                {creating ? "Creating…" : `Create GRN (${selectedLots.length})`}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
