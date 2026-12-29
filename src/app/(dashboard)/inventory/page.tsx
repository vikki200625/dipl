"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Activity, ChevronDown, FileSpreadsheet, FolderKanban, Plus, Search, Send, Shuffle } from "lucide-react";
import { ProjectMaterialsModal } from "@/components/inventory/project-materials-modal";
import { NewDispatchModal } from "@/components/inventory/new-dispatch-modal";
import { AddStockModal } from "@/components/inventory/add-stock-modal";
import { ActivityModal } from "@/components/inventory/activity-modal";
import { NewTransferModal } from "@/components/transfers/new-transfer-modal";
import { clsx } from "clsx";
import { PageHeader } from "@/components/ui/page-header";
import { DataTable, type Column } from "@/components/ui/data-table";
import { KpiCard } from "@/components/ui/kpi-card";
import { useFetch, apiFetch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inrShort, inrText, qtyDual } from "@/lib/format";
import { IncomingOrdersBell } from "@/components/inventory/incoming-orders-bell";
import { LowStockAlertBell } from "@/components/inventory/low-stock-alert-bell";
import { StockQuickView } from "@/components/inventory/stock-quick-view";

/* ── types ── */
interface StockRow {
  _id: string;
  productId: string;
  name: string;
  category: string;
  make?: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  sheet: string;
  quantity: number;
  purchasePrice: number;
  purchasePriceExact?: string;
  totalValue: number;
  totalValueExact?: string;
  quantityToDispatch?: number;
}

interface Summary {
  total: number;
  sheets: string[];
  categories: string[];
  stockValue: number;
  stockQty: number;
}

const TAB_LABELS: Record<string, string> = {
  "M.S Reducer & Elbow & Flange": "MS Reducer / Elbow / Flange",
  "HARDWARE FITTING": "Hardware Fitting",
  "Fire Alarm Panel": "Fire Alarm Panel",
  "4 way": "4 Way & Hydrant",
  VALVES: "Valves",
  "Extinguisher Fire": "Extinguisher",
  "Hose Reel & Box": "Hose Reel & Box",
  "Control Panel & Pump": "Control Panel & Pump",
  NewAge: "NewAge",
  "PVC Material": "PVC Material",
  PAINT: "Paint",
  "CABLE": "Cable",
};

export default function InventoryStockPage() {
  const canIssue = usePermission("inventory.issue");
  const canTransfer = usePermission("inventory.transfer");
  const canAdjust = usePermission("inventory.adjust");
  const router = useRouter();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [sheet, setSheet] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [openStock, setOpenStock] = useState<string | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [addStockOpen, setAddStockOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);

  const extra = useMemo(() => {
    const p: Record<string, string> = { sort: "productId", limit: "100" };
    if (sheet) p.sheet = sheet;
    return p;
  }, [sheet]);

  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } =
    useFetch<StockRow>("/api/inventory/stock", extra);

  const loadSummary = useCallback(() => {
    apiFetch("/api/materials?summary=true").then((j) => {
      if (j.success) setSummary(j.data);
    });
  }, []);

  useEffect(() => { loadSummary(); }, [loadSummary]);

  useEffect(() => {
    const t = setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 250);
    return () => clearTimeout(t);
  }, [searchInput, setSearch, setPage]);

  useEffect(() => {
    if (!actionsOpen) return;
    function onClick(e: MouseEvent) {
      if (actionsRef.current && !actionsRef.current.contains(e.target as Node)) setActionsOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [actionsOpen]);

  const columns: Column<StockRow>[] = [
    {
      key: "productId",
      label: "Code",
      render: (r) => (
        <span className="font-mono text-[12px] text-ink-700 whitespace-nowrap">{r.productId}</span>
      ),
    },
    {
      key: "name",
      label: "Description",
      render: (r) => (
        <div className="min-w-[180px]">
          <div className="font-medium text-ink-900">{r.name}</div>
          {r.size && <div className="text-[11.5px] text-ink-400">{r.size}</div>}
        </div>
      ),
    },
    {
      key: "quantity",
      label: "Qty",
      className: "text-right",
      render: (r) => (
        <span className={clsx("tnum font-medium", r.quantity <= 10 && "text-neg")}>
          {qtyDual(r.quantity, r.unit, r.name, r.countedUnit, r.countedUnitSize)}
        </span>
      ),
    },
    {
      key: "rate",
      label: "Rate",
      className: "text-right",
      render: (r) => <span className="tnum">{inrText(r.purchasePriceExact, r.purchasePrice)}</span>,
    },
    {
      key: "value",
      label: "Value",
      className: "text-right",
      render: (r) => (
        <span className="tnum font-medium">{inrText(r.totalValueExact, r.totalValue)}</span>
      ),
    },
  ];

  const sheets = summary?.sheets ?? [];

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="DIPL Godown · purchase cost"
        title="What is on hand, and where"
        description="Every stock line valued at its purchase rate — one row per material."
        actions={
          <div className="flex items-center gap-2">
            {canAdjust && (
              <button type="button" onClick={() => setAddStockOpen(true)} className="btn-primary">
                <Plus className="h-4 w-4" /> Add Material
              </button>
            )}
            <a
              href="/api/inventory/export"
              className="btn-ghost inline-flex items-center gap-1.5"
              title="Download every active material with stock position — Summary sheet first, then one sheet per category"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" /> Export materials
            </a>
            <button type="button" onClick={() => setActivityOpen(true)} className="btn-ghost">
              <Activity className="h-3.5 w-3.5" /> What&apos;s changed
            </button>
            <div className="relative" ref={actionsRef}>
              <button
                type="button"
                onClick={() => setActionsOpen((o) => !o)}
                aria-expanded={actionsOpen}
                className="btn-ghost"
              >
                Actions <ChevronDown className={clsx("h-3.5 w-3.5 transition-transform", actionsOpen && "rotate-180")} />
              </button>
              {actionsOpen && (
                <div className="absolute right-0 z-30 mt-2 w-52 divide-y divide-paper-200 overflow-hidden card shadow-lift">
                  {canIssue && (
                    <button
                      type="button"
                      onClick={() => { setDispatchOpen(true); setActionsOpen(false); }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[12.5px] text-ink-800 hover:bg-paper-100"
                    >
                      <Send className="h-4 w-4 text-ink-400" /> Direct Dispatch
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setProjectsOpen(true); setActionsOpen(false); }}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[12.5px] text-ink-800 hover:bg-paper-100"
                  >
                    <FolderKanban className="h-4 w-4 text-ink-400" /> Project materials
                  </button>
                  {canTransfer && (
                    <button
                      type="button"
                      onClick={() => { setTransferOpen(true); setActionsOpen(false); }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[12.5px] text-ink-800 hover:bg-paper-100"
                    >
                      <Shuffle className="h-4 w-4 text-ink-400" /> Transfer material
                    </button>
                  )}
                </div>
              )}
            </div>
            <LowStockAlertBell />
            <IncomingOrdersBell
              onDelivered={() => {
                refetch();
                loadSummary();
              }}
            />
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiCard
          title="Total stock value"
          value={summary ? inrShort(summary.stockValue) : "—"}
          subtitle="valued at purchase rate"
        />
        <KpiCard
          title="SKUs carrying stock"
          value={summary?.total ?? "—"}
          subtitle="with stock on hand"
        />
        <KpiCard
          title="Total quantity"
          value={summary ? summary.stockQty.toLocaleString("en-IN") : "—"}
          subtitle="units across all SKUs"
        />
      </div>

      {/* Search + sheet filter — one compact row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative w-full sm:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Search by code or description…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="field !pl-8"
          />
        </div>
        <select
          aria-label="Filter by sheet"
          value={sheet}
          onChange={(e) => { setSheet(e.target.value); setPage(1); }}
          className="field w-full sm:w-56"
        >
          <option value="">All sheets</option>
          {sheets.map((s) => (
            <option key={s} value={s}>
              {TAB_LABELS[s] ?? s}
            </option>
          ))}
        </select>
      </div>

      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        emptyMessage="No stock lines match."
        onRowClick={(r) => setOpenStock(r._id)}
        pagination={{ page, pages, total, onPageChange: setPage }}
      />

      <StockQuickView
        stockId={openStock}
        onClose={() => setOpenStock(null)}
        onChanged={() => {
          refetch();
          loadSummary();
        }}
      />

      <ProjectMaterialsModal
        open={projectsOpen}
        onClose={() => setProjectsOpen(false)}
        onChanged={() => {
          refetch();
          loadSummary();
        }}
      />

      <NewDispatchModal
        open={dispatchOpen}
        onClose={() => setDispatchOpen(false)}
        onDispatched={() => {
          refetch();
          loadSummary();
        }}
      />

      <AddStockModal
        open={addStockOpen}
        onClose={() => setAddStockOpen(false)}
        onAdded={() => {
          refetch();
          loadSummary();
        }}
      />

      <ActivityModal open={activityOpen} onClose={() => setActivityOpen(false)} />

      <NewTransferModal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        onCreated={(id) => {
          setTransferOpen(false);
          router.push(`/transfers/${id}`);
        }}
      />
    </div>
  );
}
