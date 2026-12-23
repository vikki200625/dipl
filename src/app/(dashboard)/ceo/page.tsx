"use client";

import { useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Activity,
  AlertTriangle,
  Clock,
  FileStack,
  FolderKanban,
  PackagePlus,
  Send,
  ShoppingCart,
  Truck,
  Trash2,
  MessageSquareWarning,
  FileWarning,
  PackageX,
  ReceiptText,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { ActiveChallansCard } from "@/components/challans/active-challans-card";
import { OverdueDeliveriesCard } from "@/components/procurement/overdue-deliveries-card";
import { Reveal } from "@/components/ceo/reveal";
import { BoqApprovals } from "@/components/projects/boq-approvals";
import { PulseMoreModal, type MoreKind, type OverBoqProject } from "@/components/ceo/pulse-more-modal";
import { PulseDetailsModal, type PulseDetails, type PulseKind } from "@/components/ceo/pulse-details-modal";
import { apiFetch } from "@/hooks/use-api";
import { inrShort, shortDate } from "@/lib/format";
import { useCountUp } from "@/hooks/use-count-up";

interface TodayData extends PulseDetails {
  dispatches: number;
  posRaised: number;
  posDueToday: number;
  newProjects: number;
  lowStock: number;
  pendingDeliveries: number;
  activeProjects: number;
  poValueToday: number;
  totalPOs: number;
  totalPOsValue: number;
  openIssues?: number;
  issuesToday?: number;
  issueProjects?: number;
  openShortages?: number;
  billsPending?: number;
  overBoq?: OverBoqProject[];
}

interface Financial {
  contractValue: number;
  earned: number;
  materialBillable: number;
  nonBillableCost: number;
  labour: number;
  other: number;
  totalCost: number;
  contribution: number;
  margin: number | null;
  atSite: number;
  activeProjects: number;
  onHold: number;
}

interface TrendDay {
  date: string;
  dispatches: number;
  dispatchValue: number;
  pos: number;
  poValue: number;
  arrivals: number;
}

interface Analytics {
  financial: Financial;
  costSplit: { name: string; value: number }[];
  trend30: TrendDay[];
  topProjects: {
    id: string;
    code: string;
    name: string;
    progress: number;
    contractValue: number;
    earned: number;
    totalCost: number;
    contribution: number;
    margin: number | null;
    variance: number | null;
  }[];
}

interface DeletedRow {
  id: string;
  type: "project" | "purchase_order";
  code: string;
  label: string;
  deletedAt: string;
  deletedBy: string;
  approvedBy: string;
  daysLeft: number;
}

interface MaterialTrailRow {
  id: string;
  code: string;
  description: string;
  action: "create" | "adjust";
  quantity: number | null;
  by: string;
  reason: string;
  detail: string;
  date: string;
}

interface InventoryTrail {
  addedToday: number;
  newMaterialsToday: number;
  returnsToday: number;
  added30Days: number;
  trail: MaterialTrailRow[];
}

interface CeoData {
  today: TodayData;
  analytics?: Analytics;
  deletions?: DeletedRow[];
  deletionCount?: number;
  inventory?: InventoryTrail;
}

const CHART_COLORS = ["#1f4e79", "#1f7a4d", "#b45309", "#9a9286"];
const EMPTY_FINANCIAL: Financial = {
  contractValue: 0,
  earned: 0,
  materialBillable: 0,
  nonBillableCost: 0,
  labour: 0,
  other: 0,
  totalCost: 0,
  contribution: 0,
  margin: null,
  atSite: 0,
  activeProjects: 0,
  onHold: 0,
};

function Hero({ f }: { f: Financial }) {
  const contract = useCountUp(f.contractValue / 1e7, 1200);
  const earned = useCountUp(f.earned / 1e7, 1200);
  const margin = useCountUp((f.margin ?? 0) * 100, 1200);
  const marginUp = (f.margin ?? 0) >= 0;

  const label = "label";
  const value = "mt-3 font-serif text-[34px] leading-none tracking-tight tnum sm:text-[40px]";
  const unit = "ml-1 align-baseline font-sans text-[14px] font-medium tracking-normal text-ink-400";
  const note = "mt-2.5 text-[12px] leading-snug text-ink-500";

  return (
    <div className="card ceo-shine relative overflow-hidden">
      <div className="ceo-hero-rule" />
      <div className="ceo-rise flex items-center justify-between gap-3 px-6 pt-5 md:px-8">
        <span className="label">Live portfolio</span>
        <span className="inline-flex items-center gap-2 rounded-full border border-paper-200 bg-paper-100 px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-[0.16em] text-ink-500">
          <span className="ceo-live-dot">
            <span className="ceo-live-ring" />
          </span>
          Live
        </span>
      </div>

      <div className="mt-4 grid grid-cols-1 divide-y divide-paper-200 md:grid-cols-3 md:divide-x md:divide-y-0">
        <div className="ceo-rise ceo-metric px-6 pb-6 pt-4 md:px-8 md:py-6" style={{ animationDelay: "70ms" }}>
          <div className={label}>Portfolio value</div>
          <div className={`ceo-figure ${value} text-ink-900`}>
            ₹{contract.toFixed(2)}
            <span className={unit}>Cr</span>
          </div>
          <p className={note}>
            {f.activeProjects} active · {f.onHold} on hold / delayed
          </p>
        </div>

        <div className="ceo-rise ceo-metric px-6 pb-6 pt-4 md:px-8 md:py-6" style={{ animationDelay: "150ms" }}>
          <div className={label}>Earned to date</div>
          <div className={`ceo-figure ${value} text-pos`}>
            ₹{earned.toFixed(2)}
            <span className={unit}>Cr</span>
          </div>
          <p className={note}>Recognised at today&apos;s completion</p>
        </div>

        <div className="ceo-rise ceo-metric px-6 pb-6 pt-4 md:px-8 md:py-6" style={{ animationDelay: "230ms" }}>
          <div className={label}>Live margin</div>
          <div className={`ceo-figure ${value} ${marginUp ? "text-ink-900" : "text-neg"}`}>
            {margin.toFixed(1)}
            <span className={unit}>%</span>
          </div>
          <p className={note}>Contribution ÷ earned revenue</p>
        </div>
      </div>
    </div>
  );
}

const tooltipStyle = {
  background: "rgb(252 250 246)",
  border: "1px solid rgb(214 204 187)",
  borderRadius: 6,
  fontSize: 11,
  color: "rgb(22 20 18)",
};

function TrendChart({ days }: { days: TrendDay[] }) {
  const data = days.map((d) => ({ ...d, label: shortDate(d.date) }));
  return (
    <div className="card p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <div className="text-[13px] font-semibold text-ink-900">30-day value movement</div>
          <div className="text-[11.5px] text-ink-400">Dispatch value vs purchase-order value</div>
        </div>
        <Activity className="h-4 w-4 text-ink-400" />
      </div>
      <div className="h-[260px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="dispatchFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#1f4e79" stopOpacity={0.38} />
                <stop offset="100%" stopColor="#1f4e79" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id="poFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#1f7a4d" stopOpacity={0.28} />
                <stop offset="100%" stopColor="#1f7a4d" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#e4ddd2" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#9a9286" }} interval={5} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={(v) => inrShort(Number(v))} tick={{ fontSize: 10, fill: "#9a9286" }} axisLine={false} tickLine={false} width={62} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => inrShort(Number(v))} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Area
              type="monotone"
              dataKey="dispatchValue"
              name="Dispatch value"
              stroke="#1f4e79"
              strokeWidth={2}
              fill="url(#dispatchFill)"
              isAnimationActive
              animationDuration={800}
              animationEasing="ease-out"
            />
            <Area
              type="monotone"
              dataKey="poValue"
              name="PO value"
              stroke="#1f7a4d"
              strokeWidth={2}
              fill="url(#poFill)"
              isAnimationActive
              animationDuration={950}
              animationEasing="ease-out"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function CostChart({ data }: { data: { name: string; value: number }[] }) {
  return (
    <div className="card p-4">
      <div className="mb-3">
        <div className="text-[13px] font-semibold text-ink-900">Where the money goes</div>
        <div className="text-[11.5px] text-ink-400">Billable material vs DIPL-borne cost</div>
      </div>
      <div className="h-[260px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius={62}
              outerRadius={92}
              paddingAngle={3}
              isAnimationActive
              animationDuration={850}
              animationEasing="ease-out"
            >
              {data.map((entry, i) => (
                <Cell key={entry.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />
              ))}
            </Pie>
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => inrShort(Number(v))} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
          </PieChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function ProjectChart({ projects }: { projects: Analytics["topProjects"] }) {
  const data = [...projects].reverse().map((p) => ({
    name: p.code,
    earned: p.earned,
    cost: p.totalCost,
  }));
  return (
    <div className="card p-4">
      <div className="mb-3">
        <div className="text-[13px] font-semibold text-ink-900">Project performance</div>
        <div className="text-[11.5px] text-ink-400">Top 5 by earned revenue — earned vs cost</div>
      </div>
      <div className="h-[280px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 12, left: 6, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e4ddd2" horizontal={false} />
            <XAxis type="number" tickFormatter={(v) => inrShort(Number(v))} tick={{ fontSize: 10, fill: "#9a9286" }} axisLine={false} tickLine={false} />
            <YAxis type="category" dataKey="name" tick={{ fontSize: 10, fill: "#9a9286" }} width={92} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => inrShort(Number(v))} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="earned" name="Earned" fill="#1f4e79" radius={[0, 3, 3, 0]} isAnimationActive animationDuration={800} />
            <Bar dataKey="cost" name="Cost" fill="#b45309" radius={[0, 3, 3, 0]} isAnimationActive animationDuration={950} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export default function CeoDashboardPage() {
  const [data, setData] = useState<CeoData | null>(null);
  const [loading, setLoading] = useState(true);
  const [pulse, setPulse] = useState<PulseKind | null>(null);
  const [more, setMore] = useState<MoreKind | null>(null);

  useEffect(() => {
    apiFetch("/api/dashboard/ceo").then((j) => {
      if (j.success) setData(j.data);
      setLoading(false);
    });
  }, []);

  if (loading) {
    return (
      <div className="space-y-8">
        <PageHeader title="CEO Dashboard" kicker="Executive Overview" />
        <div className="card h-40 ceo-skeleton" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="card-pad h-28 ceo-skeleton" />
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card h-72 ceo-skeleton" />
          <div className="card h-72 ceo-skeleton" />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-6">
        <PageHeader title="CEO Dashboard" kicker="Executive Overview" />
        <div className="card-pad text-center text-ink-400 py-16">Unable to load dashboard data.</div>
      </div>
    );
  }

  const t = data.today;
  const f = data.analytics?.financial ?? EMPTY_FINANCIAL;
  const trend = data.analytics?.trend30 ?? [];
  const costSplit = data.analytics?.costSplit ?? [];
  const topProjects = data.analytics?.topProjects ?? [];
  const deletions = data.deletions ?? [];
  const inventory = data.inventory;
  const materialTrail = inventory?.trail ?? [];

  return (
    <div className="space-y-8">
      <PageHeader
        title="CEO Dashboard"
        kicker="Executive Overview"
        description={`Today — ${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}`}
        actions={
          <Link href="/procurement#purchase-orders">
            <Button variant="secondary">
              <FileStack className="h-4 w-4" /> See all POs
            </Button>
          </Link>
        }
      />

      <BoqApprovals />

      <Reveal delay={0}>
      <section>
        <SectionHeader title="Today's pulse" description="What moved today across operations." />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
          <ActiveChallansCard />
          <OverdueDeliveriesCard />
          <KpiCard title="Dispatches today" value={t.dispatches} icon={Send} animate index={0} subtitle="Materials dispatched from inventory" tone={t.dispatches > 0 ? "pos" : "default"} onClick={() => setPulse("dispatches")} />
          <KpiCard title="POs raised today" value={t.posRaised} icon={ShoppingCart} animate index={1} subtitle={t.poValueToday > 0 ? `Worth ${inrShort(t.poValueToday)}` : "No orders placed"} tone={t.posRaised > 0 ? "pos" : "default"} onClick={() => setPulse("posRaised")} />
          <KpiCard title="Deliveries due today" value={t.posDueToday} icon={Truck} animate index={2} subtitle="POs expected to arrive today" tone={t.posDueToday > 0 ? "warn" : "default"} onClick={() => setPulse("posDue")} />
          <KpiCard title="New projects" value={t.newProjects} icon={FolderKanban} animate index={3} subtitle={`${t.activeProjects} active total`} tone={t.newProjects > 0 ? "pos" : "default"} onClick={() => setPulse("newProjects")} />
          <KpiCard title="Low stock items" value={t.lowStock} icon={AlertTriangle} animate index={4} subtitle="Below reorder threshold" tone={t.lowStock > 0 ? "neg" : "pos"} onClick={() => setMore("lowStock")} />
          <KpiCard title="In transit" value={t.pendingDeliveries} icon={Clock} animate index={5} subtitle="Dispatched, awaiting site delivery" tone={t.pendingDeliveries > 0 ? "warn" : "default"} onClick={() => setMore("inTransit")} />
          <KpiCard title="Today's PO value" value={t.poValueToday > 0 ? inrShort(t.poValueToday) : "—"} icon={Activity} animate index={6} subtitle="Total purchase orders placed today" onClick={() => setPulse("posRaised")} />
          <KpiCard title="Total POs" value={t.totalPOs} icon={FileStack} animate index={6} subtitle={t.totalPOsValue > 0 ? `${inrShort(t.totalPOsValue)} lifetime` : "No orders placed yet"} onClick={() => setMore("totalPos")} />
          <KpiCard title="Deleted (30d)" value={data.deletionCount ?? deletions.length} icon={Trash2} animate index={7} subtitle="Projects and POs in recycle" tone={(data.deletionCount ?? 0) > 0 ? "warn" : "default"} onClick={() => setMore("deleted")} />
          <KpiCard
            title="Materials added today"
            value={inventory?.addedToday ?? 0}
            icon={PackagePlus}
            animate
            index={8}
            subtitle={`${inventory?.newMaterialsToday ?? 0} new · ${inventory?.returnsToday ?? 0} returns`}
            tone={(inventory?.addedToday ?? 0) > 0 ? "pos" : "default"}
            onClick={() => setMore("materialsAdded")}
          />
          <KpiCard
            title="Reported issues"
            value={t.openIssues ?? 0}
            icon={MessageSquareWarning}
            animate
            index={9}
            subtitle={(t.openIssues ?? 0) > 0 ? `Open · ${t.issueProjects ?? 0} project${t.issueProjects === 1 ? "" : "s"} · ${t.issuesToday ?? 0} today` : "From site, via WhatsApp"}
            tone={(t.openIssues ?? 0) > 0 ? "neg" : "pos"}
            onClick={() => setPulse("issues")}
          />
          <KpiCard
            title="Material shortages"
            value={t.openShortages ?? 0}
            icon={PackageX}
            animate
            index={10}
            subtitle="Project needs not yet ordered"
            tone={(t.openShortages ?? 0) > 0 ? "warn" : "default"}
            onClick={() => setMore("shortages")}
          />
          <KpiCard
            title="Bills pending"
            value={t.billsPending ?? 0}
            icon={ReceiptText}
            animate
            index={11}
            subtitle="Delivered, supplier bill not captured"
            tone={(t.billsPending ?? 0) > 0 ? "warn" : "default"}
            onClick={() => setMore("billsPending")}
          />
          <KpiCard
            title="Over the BOQ"
            value={t.overBoq?.length ?? 0}
            icon={FileWarning}
            animate
            index={12}
            subtitle={
              (t.overBoq?.length ?? 0) > 0
                ? `Projects · ${t.overBoq!.reduce((n, p) => n + p.items.length, 0)} items asked beyond expected`
                : "Every project within its BOQ"
            }
            tone={(t.overBoq?.length ?? 0) > 0 ? "neg" : "pos"}
            onClick={() => setMore("overBoq")}
          />
        </div>
        <PulseDetailsModal
          kind={pulse}
          count={pulse === "issues" ? t.openIssues ?? 0 : pulse === "dispatches" ? t.dispatches : pulse === "posRaised" ? t.posRaised : pulse === "posDue" ? t.posDueToday : t.newProjects}
          data={t}
          onClose={() => setPulse(null)}
        />
        <PulseMoreModal kind={more} onClose={() => setMore(null)} deleted={deletions} added={materialTrail} overBoq={t.overBoq} />
      </section>
      </Reveal>

      <Hero f={f} />

      <Reveal delay={60}>
      <section>
        <SectionHeader
          title="Portfolio KPIs"
          description="Live financial position across all projects, including DIPL-borne non-billable cost."
        />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
          <KpiCard title="Contract value" value={f.contractValue / 1e7} prefix="₹" suffix=" Cr" decimals={2} animate index={0} subtitle="Total portfolio value" />
          <KpiCard title="Earned revenue" value={f.earned / 1e7} prefix="₹" suffix=" Cr" decimals={2} animate index={1} subtitle="Recognised to date" tone="pos" />
          <KpiCard title="Contribution" value={f.contribution / 1e7} prefix="₹" suffix=" Cr" decimals={2} animate index={2} subtitle="Earned less total cost" tone={f.contribution >= 0 ? "pos" : "neg"} />
          <KpiCard title="Material cost" value={f.materialBillable + f.nonBillableCost} prefix="₹" animate index={3} subtitle={`Incl. ${inrShort(f.nonBillableCost)} DIPL cost`} />
          <KpiCard title="At site" value={f.atSite} prefix="₹" animate index={4} subtitle="Value of stock at site" />
        </div>
      </section>
      </Reveal>

      <Reveal delay={120}>
      <section>
        <SectionHeader title="Analytics" description="Cost split, value trends and the projects driving the numbers." />
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="ceo-rise" style={{ animationDelay: "80ms" }}>
            <TrendChart days={trend} />
          </div>
          <div className="ceo-rise" style={{ animationDelay: "160ms" }}>
            <CostChart data={costSplit} />
          </div>
        </div>
        <div className="mt-4 ceo-rise" style={{ animationDelay: "240ms" }}>
          <ProjectChart projects={topProjects} />
        </div>
      </section>
      </Reveal>


      <Reveal delay={210}>
        <section>
          <span id="inventory-trail" />
          <SectionHeader
            title="Inventory addition trail"
            description={`${inventory?.addedToday ?? 0} added today · ${inventory?.added30Days ?? 0} in the last 30 days — what was added, when, by whom and why.`}
          />
          <div className="card overflow-hidden ceo-rise" style={{ animationDelay: "260ms" }}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px]">
                <thead>
                  <tr>
                    <th className="th">Date</th>
                    <th className="th">Added by</th>
                    <th className="th">Code</th>
                    <th className="th">Description</th>
                    <th className="th">Activity</th>
                    <th className="th text-right">Qty</th>
                    <th className="th">Reason</th>
                    <th className="th">Note / source</th>
                  </tr>
                </thead>
                <tbody>
                  {materialTrail.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-[13px] text-ink-400">
                        No material additions recorded yet.
                      </td>
                    </tr>
                  )}
                  {materialTrail.map((m) => (
                    <tr key={m.id} className="hover:bg-paper-100/60 transition-colors">
                      <td className="td whitespace-nowrap text-[12px] text-ink-500">{formatStamp(m.date)}</td>
                      <td className="td">{m.by}</td>
                      <td className="td font-mono text-[11px] text-ink-400">{m.code}</td>
                      <td className="td">
                        <div className="font-medium text-ink-900">{m.description}</div>
                      </td>
                      <td className="td text-ink-500">{m.action === "create" ? "New material" : "Stock added"}</td>
                      <td className="tdn">{m.quantity ?? "—"}</td>
                      <td className="td">{m.reason}</td>
                      <td className="td text-ink-500">{m.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </Reveal>

      {topProjects.length > 0 && (
      <Reveal delay={240}>
        <section>
          <SectionHeader title="Top projects" description="Ranked by earned revenue, with live BOQ variance." />
          <div className="card overflow-hidden ceo-rise" style={{ animationDelay: "320ms" }}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr>
                    <th className="th">Project</th>
                    <th className="th text-right">Earned</th>
                    <th className="th text-right">Cost</th>
                    <th className="th text-right">Contribution</th>
                    <th className="th text-right">Variance</th>
                    <th className="th w-40">Progress</th>
                  </tr>
                </thead>
                <tbody>
                  {topProjects.map((p, i) => (
                    <tr
                      key={p.id}
                      className="ceo-row-in hover:bg-paper-100/60 transition-colors"
                      style={{ animationDelay: `${i * 70}ms` }}
                    >
                      <td className="td">
                        <div className="font-medium text-ink-900">{p.name}</div>
                        <div className="font-mono text-[11px] text-ink-400">{p.code}</div>
                      </td>
                      <td className="tdn">{inrShort(p.earned)}</td>
                      <td className="tdn text-ink-500">{inrShort(p.totalCost)}</td>
                      <td className={clsxTone(p.contribution)}>{inrShort(p.contribution)}</td>
                      <td className={clsxTone(p.variance)}>
                        {p.variance == null ? "—" : `${p.variance > 0 ? "+" : ""}${inrShort(p.variance)}`}
                      </td>
                      <td className="td">
                        <div className="ceo-bar-track w-32">
                          <div
                            className="ceo-bar-fill"
                            style={
                              {
                                "--bar-width": `${p.progress}%`,
                                animationDelay: `${i * 70 + 200}ms`,
                              } as CSSProperties
                            }
                          />
                        </div>
                        <span className="text-[10.5px] text-ink-400">{p.progress}%</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </Reveal>
      )}

      <Reveal delay={300}>
        <section>
          <SectionHeader
            title="Deletion activity"
            description="Every project and purchase order deleted in the last 30 days — who deleted it and who authorised it."
          />
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr>
                    <th className="th">Item</th>
                    <th className="th">Type</th>
                    <th className="th">Deleted by</th>
                    <th className="th">Permission given by</th>
                    <th className="th">Date</th>
                    <th className="th text-right">Days left</th>
                  </tr>
                </thead>
                <tbody>
                  {deletions.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[13px] text-ink-400">
                        No deletions in the last 30 days.
                      </td>
                    </tr>
                  )}
                  {deletions.map((d) => (
                    <tr key={`${d.type}-${d.id}`} className="hover:bg-paper-100/60 transition-colors">
                      <td className="td">
                        <div className="font-medium text-ink-900">{d.label}</div>
                        <div className="font-mono text-[11px] text-ink-400">{d.code}</div>
                      </td>
                      <td className="td text-ink-500">{d.type === "project" ? "Project" : "Purchase order"}</td>
                      <td className="td">{d.deletedBy}</td>
                      <td className="td">{d.approvedBy}</td>
                      <td className="td whitespace-nowrap text-[12px] text-ink-500">{shortDate(d.deletedAt)}</td>
                      <td className="tdn">{d.daysLeft}d</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </Reveal>

      <p className="flex items-center gap-1 text-[11px] text-ink-400">
        Live data · <ArrowUpRight className="h-3 w-3" /> 30-day window ending today
      </p>
    </div>
  );
}

function formatStamp(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function clsxTone(v: number | null) {
  if (v == null) return "tdn text-ink-400";
  return v >= 0 ? "tdn text-pos font-medium" : "tdn text-neg font-semibold";
}
