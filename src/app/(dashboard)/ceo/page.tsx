"use client";

import { useEffect, useState } from "react";
import {
  Send,
  ShoppingCart,
  Truck,
  FolderKanban,
  AlertTriangle,
  Clock,
  Activity,
  FileStack,
} from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { ActiveChallansCard } from "@/components/challans/active-challans-card";
import { OverdueDeliveriesCard } from "@/components/procurement/overdue-deliveries-card";
import { apiFetch } from "@/hooks/use-api";
import { inrShort } from "@/lib/format";

interface CeoData {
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
}

export default function CeoDashboardPage() {
  const [data, setData] = useState<CeoData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/api/dashboard/ceo").then((j) => {
      if (j.success) setData(j.data.today);
      setLoading(false);
    });
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader title="CEO Dashboard" kicker="Executive Overview" />
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="card-pad h-28 animate-pulse bg-paper-100" />
          ))}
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

  return (
    <div className="space-y-8">
      <PageHeader
        title="CEO Dashboard"
        kicker="Executive Overview"
        description={`Today — ${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}`}
      />

      {/* ── KPI cards ── */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <ActiveChallansCard />
        <OverdueDeliveriesCard />
        <KpiCard
          title="Dispatches today"
          value={data.dispatches}
          icon={Send}
          subtitle="Materials dispatched from inventory"
          tone={data.dispatches > 0 ? "pos" : "default"}
        />
        <KpiCard
          title="POs raised today"
          value={data.posRaised}
          icon={ShoppingCart}
          subtitle={data.poValueToday > 0 ? `Worth ${inrShort(data.poValueToday)}` : "No orders placed"}
          tone={data.posRaised > 0 ? "pos" : "default"}
        />
        <KpiCard
          title="Deliveries due today"
          value={data.posDueToday}
          icon={Truck}
          subtitle="POs expected to arrive today"
          tone={data.posDueToday > 0 ? "warn" : "default"}
        />
        <KpiCard
          title="New projects"
          value={data.newProjects}
          icon={FolderKanban}
          subtitle={`${data.activeProjects} active total`}
          tone={data.newProjects > 0 ? "pos" : "default"}
        />
        <KpiCard
          title="Low stock items"
          value={data.lowStock}
          icon={AlertTriangle}
          subtitle="Below reorder threshold"
          tone={data.lowStock > 0 ? "neg" : "pos"}
        />
        <KpiCard
          title="In transit"
          value={data.pendingDeliveries}
          icon={Clock}
          subtitle="Dispatched, awaiting site delivery"
          tone={data.pendingDeliveries > 0 ? "warn" : "default"}
        />
        <KpiCard
          title="Today's PO value"
          value={data.poValueToday > 0 ? inrShort(data.poValueToday) : "—"}
          icon={Activity}
          subtitle="Total purchase orders placed today"
        />
        <KpiCard
          title="Total POs"
          value={data.totalPOs}
          icon={FileStack}
          subtitle={data.totalPOsValue > 0 ? `${inrShort(data.totalPOsValue)} lifetime` : "No orders placed yet"}
        />
      </div>
    </div>
  );
}
