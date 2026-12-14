"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClipboardCheck, FilePlus } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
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
interface Pending {
  project: ProjectRef | null;
  projectId: string;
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
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    apiFetch("/api/grns").then((j) => j.success && setData(j.data));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function generate(p: Pending) {
    setBusy(p.projectId);
    setError("");
    const res = await apiPost("/api/grns", { project: p.projectId });
    setBusy("");
    if (res.success === false) return setError(res.error?.message ?? "Could not generate the GRN.");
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
                    <th className="th text-right">Challan days</th>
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
                      <td className="tdn">{p.days.length}</td>
                      <td className="tdn">{p.lines}</td>
                      <td className="tdn">{p.quantity.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>
                      <td className="td text-right">
                        {canGenerate && (
                          <Button size="sm" variant="secondary" onClick={() => generate(p)} disabled={busy === p.projectId}>
                            <FilePlus className="h-3.5 w-3.5" /> {busy === p.projectId ? "Generating…" : "Generate GRN"}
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
    </div>
  );
}
