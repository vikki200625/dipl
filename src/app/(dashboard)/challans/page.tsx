"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus, FileText, FileStack, PackageCheck, Send, Truck } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { EmptyState } from "@/components/ui/empty-state";
import { ActiveChallansCard } from "@/components/challans/active-challans-card";
import { usePermission } from "@/hooks/use-permission";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { inr, inrShort, shortDate } from "@/lib/format";

interface ProjectRef {
  projectId: string;
  name: string;
}
interface MadeChallan {
  _id: string;
  challanNo: string;
  dispatchDate: string;
  source?: "vendor" | "inventory";
  project: ProjectRef | null;
  vehicleNumber?: string;
  transportMode: string;
  lines: number;
  value: number;
}
interface Pending {
  project: ProjectRef | null;
  projectId: string;
  date: string;
  source: "vendor" | "inventory";
  lines: number;
  value: number;
}

const sourceLabel = (s?: "vendor" | "inventory") => (s === "vendor" ? "Vendor delivery" : "From DIPL Godown");

function scrollToSection(id: string) {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(id)?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
}

export default function ChallansPage() {
  const router = useRouter();
  const canGenerate = usePermission("inventory.issue");
  const [data, setData] = useState<{ challans: MadeChallan[]; pending: Pending[] } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    apiFetch("/api/challans").then((j) => j.success && setData(j.data));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function generate(p: Pending) {
    const key = `${p.projectId}|${p.date}|${p.source}`;
    setBusy(key);
    setError("");
    const res = await apiPost("/api/challans", { project: p.projectId, date: p.date, source: p.source });
    setBusy("");
    if (res.success === false) return setError(res.error?.message ?? "Could not generate the challan.");
    router.push(`/challans/${res.data._id}`);
  }

  const pendingValue = (data?.pending ?? []).reduce((s, p) => s + p.value, 0);
  const totalValue = (data?.challans ?? []).reduce((s, c) => s + c.value, 0);

  return (
    <div className="space-y-10">
      <PageHeader
        // kicker="Inventory · transport documents"
        title="Delivery challans"
      // description="A challan covers everything sent to one project on one day. Generate it once the material is in transit or delivered."
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <ActiveChallansCard />
        <KpiCard
          title="Awaiting a challan"
          value={data ? data.pending.length : "—"}
          icon={Send}
          subtitle={data ? (data.pending.length > 0 ? `${inrShort(pendingValue)} not yet on a challan` : "Nothing waiting") : "Loading…"}
          tone={data && data.pending.length > 0 ? "warn" : "default"}
          onClick={() => scrollToSection("ready-to-generate")}
        />
        <KpiCard
          title="Challans generated"
          value={data ? data.challans.length : "—"}
          icon={FileStack}
          subtitle={data ? `${inrShort(totalValue)} total` : "Loading…"}
          onClick={() => scrollToSection("generated-challans")}
        />
        <KpiCard title="Transport modes" value="Road · Rail · Air" icon={Truck} subtitle="Set per challan" />
      </div>

      {error && <p className="text-[13px] text-neg">{error}</p>}

      <section id="ready-to-generate" className="scroll-mt-16 lg:scroll-mt-6">
        <SectionHeader
          title="Ready to generate"
          description={
            data
              ? data.pending.length
                ? `${data.pending.length} dispatch day${data.pending.length === 1 ? "" : "s"} without a challan`
                : "Every sent dispatch already has a challan."
              : "Loading…"
          }
        />
        <div className="card overflow-hidden">
          {!data ? (
            <div className="p-6 space-y-2">
              {[0, 1].map((i) => (
                <div key={i} className="h-5 bg-paper-100 animate-pulse" />
              ))}
            </div>
          ) : data.pending.length === 0 ? (
            <EmptyState icon={PackageCheck} title="Nothing waiting" description="Every in-transit or delivered dispatch already has a challan covering it." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Dispatch date</th>
                    <th className="th">Project</th>
                    <th className="th">Journey</th>
                    <th className="th text-right">Items</th>
                    <th className="th text-right">Value</th>
                    <th className="th w-44" />
                  </tr>
                </thead>
                <tbody>
                  {data.pending.map((p) => (
                    <tr key={`${p.projectId}|${p.date}|${p.source}`}>
                      <td className="td whitespace-nowrap">{shortDate(p.date)}</td>
                      <td className="td">
                        <span className="font-mono text-[12px] text-ink-500">{p.project?.projectId}</span> {p.project?.name}
                      </td>
                      <td className="td text-ink-500">{sourceLabel(p.source)}</td>
                      <td className="tdn">{p.lines}</td>
                      <td className="tdn">{inr(p.value)}</td>
                      <td className="td text-right">
                        {canGenerate && (
                          <Button size="sm" variant="secondary" onClick={() => generate(p)} disabled={busy === `${p.projectId}|${p.date}|${p.source}`}>
                            <FilePlus className="h-3.5 w-3.5" /> {busy === `${p.projectId}|${p.date}|${p.source}` ? "Generating…" : "Generate challan"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section id="generated-challans" className="scroll-mt-16 lg:scroll-mt-6">
        <SectionHeader
          title="Generated challans"
          description={data ? (data.challans.length ? `${data.challans.length} challan${data.challans.length === 1 ? "" : "s"}` : "No challans generated yet.") : "Loading…"}
        />
        <div className="card overflow-hidden">
          {!data ? (
            <div className="p-6 space-y-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-5 bg-paper-100 animate-pulse" />
              ))}
            </div>
          ) : data.challans.length === 0 ? (
            <EmptyState icon={FileText} title="No challans yet" description="Generate one above once a dispatch is in transit or delivered." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Challan</th>
                    <th className="th">Dispatch date</th>
                    <th className="th">Project</th>
                    <th className="th">Journey</th>
                    <th className="th">Transport</th>
                    <th className="th text-right">Items</th>
                    <th className="th text-right">Value</th>
                    <th className="th w-20" />
                  </tr>
                </thead>
                <tbody>
                  {data.challans.map((c) => (
                    <tr key={c._id} className="hover:bg-paper-100/80 transition-colors">
                      <td className="td font-mono text-[12px]">{c.challanNo}</td>
                      <td className="td whitespace-nowrap">{shortDate(c.dispatchDate)}</td>
                      <td className="td">{c.project?.name ?? "—"}</td>
                      <td className="td text-ink-500">{sourceLabel(c.source)}</td>
                      <td className="td text-ink-500">
                        {c.transportMode}
                        {c.vehicleNumber ? ` · ${c.vehicleNumber}` : ""}
                      </td>
                      <td className="tdn">{c.lines}</td>
                      <td className="tdn">{inr(c.value)}</td>
                      <td className="td text-right">
                        <Link href={`/challans/${c._id}`} className="link text-[12.5px] inline-flex items-center gap-1">
                          <FileText className="h-3.5 w-3.5" /> View
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
