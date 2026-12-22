"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ShoppingCart } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/ui/kpi-card";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading-state";
import { apiFetch } from "@/hooks/use-api";
import { inr, qtyDual } from "@/lib/format";

interface ProjectRef {
  _id: string;
  projectId: string;
  name: string;
}

interface LowStockItem {
  _id: string;
  productId: string;
  name: string;
  category: string;
  make?: string;
  size?: string;
  unit: string;
  billingType?: "billable" | "non-billable";
  countedUnit?: string;
  countedUnitSize?: number;
  minStock: number;
  quantity: number;
  rate: number;
  shortBy: number;
  projects: ProjectRef[];
}

function toRestockLine(i: LowStockItem) {
  return {
    material: i._id,
    productId: i.productId,
    name: i.name + (i.size ? ` · ${i.size}` : ""),
    unit: i.unit,
    quantity: i.shortBy,
    rate: i.rate,
    billingType: i.billingType === "non-billable" ? "non-billable" : "billable",
  };
}

export default function LowStockReportPage() {
  const router = useRouter();
  const [items, setItems] = useState<LowStockItem[] | null>(null);

  useEffect(() => {
    apiFetch("/api/materials/low-stock").then((j) => {
      if (j.success) setItems(j.data.items);
      else setItems([]);
    });
  }, []);

  // Every item grouped under each project it's actually been dispatched to —
  // the same item can appear under more than one project if several draw on it.
  // Items never sent to any project fall into "General stock".
  const groups = useMemo(() => {
    if (!items) return [];
    const byProject = new Map<string, { project: ProjectRef | null; items: LowStockItem[] }>();
    for (const i of items) {
      if (i.projects.length === 0) {
        const bucket = byProject.get("__general") ?? { project: null, items: [] };
        bucket.items.push(i);
        byProject.set("__general", bucket);
      } else {
        for (const p of i.projects) {
          const bucket = byProject.get(p._id) ?? { project: p, items: [] };
          bucket.items.push(i);
          byProject.set(p._id, bucket);
        }
      }
    }
    return [...byProject.values()].sort((a, b) => b.items.length - a.items.length);
  }, [items]);

  const shortfallValue = useMemo(
    () => (items ?? []).reduce((sum, i) => sum + i.shortBy * i.rate, 0),
    [items]
  );

  function orderShortfall(targets: LowStockItem[], project?: ProjectRef | null) {
    const restock = targets.map(toRestockLine);
    const params = new URLSearchParams({ restock: JSON.stringify(restock) });
    if (project) {
      params.set("destination", "project");
      params.set("project", project._id);
    }
    router.push(`/procurement/new?${params.toString()}`);
  }

  if (items === null) return <LoadingState text="Loading low stock report…" />;

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="DIPL Godown"
        title="Low stock, by project"
        description="Every material below its minimum stock, and which projects have been drawing it down. Order the shortfall for one project, or everything at once."
        actions={
          items.length > 0 && (
            <Button onClick={() => orderShortfall(items)}>
              <ShoppingCart className="h-3.5 w-3.5" /> Order all shortfalls ({items.length})
            </Button>
          )
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <KpiCard title="Items below minimum" value={items.length} tone="warn" />
        <KpiCard title="Projects affected" value={groups.filter((g) => g.project).length} />
        <KpiCard title="Shortfall value" value={inr(shortfallValue)} tone="neg" />
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={AlertTriangle}
          title="Nothing below minimum stock"
          description="Every tracked material is at or above its reorder threshold."
        />
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <div key={g.project?._id ?? "general"} className="card overflow-hidden">
              <div className="px-4 py-3 border-b border-paper-200 bg-paper-100/80 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold text-ink-900 truncate">
                    {g.project ? g.project.name : "General stock"}
                  </div>
                  {g.project && <div className="text-[11.5px] text-ink-400">{g.project.projectId}</div>}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-[12px] text-ink-500">{g.items.length} short</span>
                  <Button size="sm" variant="secondary" onClick={() => orderShortfall(g.items, g.project)}>
                    <ShoppingCart className="h-3.5 w-3.5" />
                    Order shortfall ({g.items.length})
                  </Button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Material</th>
                      <th className="th">Category</th>
                      <th className="th text-right">On hand</th>
                      <th className="th text-right">Minimum</th>
                      <th className="th text-right">Short by</th>
                      <th className="th text-right">Shortfall value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.items.map((i) => (
                      <tr key={i._id} className="border-t border-paper-200">
                        <td className="td">
                          <div className="font-medium text-ink-900">
                            {i.name}
                            {i.size && <span className="text-ink-400"> · {i.size}</span>}
                          </div>
                          <div className="text-[11.5px] text-ink-400">{i.productId}</div>
                        </td>
                        <td className="td text-ink-500">{i.category}</td>
                        <td className="td text-right tabular-nums">{qtyDual(i.quantity, i.unit, i.name, i.countedUnit, i.countedUnitSize)}</td>
                        <td className="td text-right tabular-nums text-ink-500">{qtyDual(i.minStock, i.unit, i.name, i.countedUnit, i.countedUnitSize)}</td>
                        <td className="td text-right tabular-nums font-semibold text-neg">
                          −{qtyDual(i.shortBy, i.unit, i.name, i.countedUnit, i.countedUnitSize)}
                        </td>
                        <td className="td text-right tabular-nums">{inr(i.shortBy * i.rate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
