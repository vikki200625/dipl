"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Modal } from "@/components/ui/modal";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch, apiPost, useFetch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inr, inrRate, inrShort, isMetreUnit, qtyDual, shortDate } from "@/lib/format";
import { PendingDeliveriesBell } from "@/components/inventory/pending-deliveries-bell";
import { StockQuickView } from "@/components/inventory/stock-quick-view";

/* ── types ── */
interface Material {
  _id: string;
  productId: string;
  name: string;
  category: string;
  subCategory?: string;
  make?: string;
  modelNo?: string;
  unit: string;
  /** Default commercial nature — billable to the customer, or DIPL's own cost. */
  billingType?: "billable" | "non-billable";
  countedUnit?: string;
  countedUnitSize?: number;
  size?: string;
  specs?: Record<string, string | number>;
  sheet: string;
  srNo?: number;
  /* enriched from inventory_logs */
  stockId: string | null;
  quantity: number;
  available: number;
  purchasePrice: number;
  totalValue: number;
  addedAt: string | null;
}

interface Summary {
  total: number;
  sheets: string[];
  categories: string[];
  stockValue: number;
  stockQty: number;
}

/* ── short display labels for the long category names ── */
const TAB_LABELS: Record<string, string> = {
  "MS/GI Pipe Fitting/elbow/flange": "MS/GI Pipe Fitting",
  "Fire Extinguisher and Bucket": "Extinguisher & Bucket",
  "Hydrant Valve and Sprinkler": "Hydrant Valve & Sprinkler",
};

const emptyForm = {
  name: "",
  category: "",
  make: "",
  modelNo: "",
  unit: "Nos",
  billingType: "billable",
  countedUnit: "",
  countedUnitSize: "",
  size: "",
  quantity: "",
  purchasePrice: "",
};

/* ── page ── */
export default function MaterialCataloguePage() {
  const canCreate = usePermission("product.create");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [sheet, setSheet] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [openStock, setOpenStock] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>([]);

  const extra = useMemo(() => {
    const p: Record<string, string> = { sort: "productId", limit: "100" };
    if (sheet) p.sheet = sheet;
    return p;
  }, [sheet]);

  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } =
    useFetch<Material>("/api/materials", extra);

  const loadSummary = useCallback(() => {
    apiFetch("/api/materials?summary=true").then((j) => {
      if (j.success) setSummary(j.data);
    });
  }, []);

  useEffect(() => { loadSummary(); }, [loadSummary]);

  useEffect(() => {
    apiFetch("/api/categories?limit=200&sort=name").then((j) => {
      if (j.success) setCategories(j.data.map((c: { name: string }) => c.name));
    });
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 250);
    return () => clearTimeout(t);
  }, [searchInput, setSearch, setPage]);

  const set = (field: string, value: string) => setForm((f) => ({ ...f, [field]: value }));

  function openCreate() {
    setForm(emptyForm);
    setSaveError("");
    setModalOpen(true);
  }

  async function handleSave() {
    if (!form.name || !form.category || !form.unit) return;
    setSaving(true);
    setSaveError("");
    const res = await apiPost("/api/materials", {
      ...form,
      quantity: form.quantity ? Number(form.quantity) : 0,
      purchasePrice: form.purchasePrice ? Number(form.purchasePrice) : 0,
      countedUnit: form.countedUnit || undefined,
      countedUnitSize: form.countedUnitSize ? Number(form.countedUnitSize) : undefined,
    });
    setSaving(false);
    if (res.success === false) {
      setSaveError(res.error?.message ?? "Could not add the material.");
      return;
    }
    setModalOpen(false);
    refetch();
    loadSummary();
  }

  /* ── table columns ── */
  const columns: Column<Material>[] = [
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
          {r.subCategory && <div className="text-[11.5px] text-ink-400">{r.subCategory}</div>}
        </div>
      ),
    },
    {
      key: "make",
      label: "Make",
      render: (r) => r.make ? <span className="text-ink-700">{r.make}</span> : <span className="text-ink-400">—</span>,
    },
    {
      key: "size",
      label: "Size / Spec",
      render: (r) => r.size ? <span className="whitespace-nowrap text-ink-700">{r.size}</span> : <span className="text-ink-400">—</span>,
    },
    { key: "unit", label: "Unit" },
    {
      key: "category",
      label: "Category",
      render: (r) => <Chip tone="slate">{r.category}</Chip>,
    },
    {
      key: "billingType",
      label: "Billing",
      render: (r) =>
        r.billingType === "non-billable" ? (
          <Chip tone="green">Non-billable</Chip>
        ) : (
          <Chip tone="slate">Billable</Chip>
        ),
    },
    {
      key: "available",
      label: "Qty",
      className: "text-right",
      render: (r) => (
        <span className="tnum font-medium">{r.available > 0 ? qtyDual(r.available, r.unit, r.name, r.countedUnit, r.countedUnitSize) : <span className="text-ink-400">—</span>}</span>
      ),
    },
    {
      key: "rate",
      label: "Purchase rate",
      className: "text-right",
      render: (r) => (
        <span className="tnum">{r.purchasePrice > 0 ? inrRate(r.purchasePrice) : <span className="text-ink-400">—</span>}</span>
      ),
    },
    {
      key: "value",
      label: "Value",
      className: "text-right",
      render: (r) => {
        // Current stock valued at the weighted-average purchase price — not the lifetime
        // received quantity, which would overstate the value of anything already dispatched.
        const val = r.purchasePrice * r.available;
        return (
          <div className="text-right">
            <span className="tnum font-medium">{val > 0 ? inr(val) : <span className="text-ink-400">—</span>}</span>
            {val > 0 && (
              <div className="text-[10.5px] text-ink-400 tnum">
                {inrRate(r.purchasePrice)} × {r.available}
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: "addedAt",
      label: "Added",
      render: (r) => r.addedAt ? <span className="text-[12px] text-ink-500 whitespace-nowrap">{shortDate(r.addedAt)}</span> : <span className="text-ink-400">—</span>,
    },
  ];

  const sheets = summary?.sheets ?? [];

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Catalogue · material list"
        title="Every SKU behind the ledger"
        description="The material master — all items from the workbook, one row per product-size variant."
        actions={
          <div className="flex items-center gap-2">
            {canCreate && (
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" /> Add Material
              </Button>
            )}
            <PendingDeliveriesBell />
          </div>
        }
      />

      {/* KPI row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiCard
          title="SKUs in catalogue"
          value={summary?.total ?? "—"}
          subtitle={summary ? `across ${summary.sheets.length} sheets` : undefined}
        />
        <KpiCard
          title="Categories"
          value={summary?.categories.length ?? "—"}
          subtitle="product groupings"
        />
        <KpiCard
          title="Total stock value"
          value={summary ? inrShort(summary.stockValue) : "—"}
          subtitle="valued at purchase rate"
        />
      </div>

      {/* Search + sheet filter — one compact row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative w-full sm:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Search code, name, make or size…"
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

      {/* Table */}
      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        onRowClick={(r) => r.stockId && setOpenStock(r.stockId)}
        emptyMessage="No materials match."
        pagination={{ page, pages, total, onPageChange: setPage }}
      />

      <StockQuickView
        stockId={openStock}
        onClose={() => setOpenStock(null)}
        onChanged={() => { refetch(); loadSummary(); }}
      />

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Add Material" maxWidth="max-w-2xl">
        <div className="grid grid-cols-2 gap-4">
          <FormInput label="Description" required value={form.name} onChange={(e) => set("name", e.target.value)} className="col-span-2" />
          <FormSelect label="Category" required value={form.category} onChange={(e) => set("category", e.target.value)}>
            <option value="">Select category</option>
            {[...new Set([...(summary?.categories ?? []), ...categories].filter((c): c is string => !!c && !!c.trim()))].sort((a, b) => a.localeCompare(b)).map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </FormSelect>
          <FormInput label="Unit" required value={form.unit} onChange={(e) => set("unit", e.target.value)} placeholder="Nos, Mtr, Kg…" />
          <FormSelect label="Billing" value={form.billingType} onChange={(e) => set("billingType", e.target.value)}>
            <option value="billable">Billable — charged to the customer</option>
            <option value="non-billable">Non-billable — DIPL&apos;s own cost</option>
          </FormSelect>
          <FormInput label="Make" value={form.make} onChange={(e) => set("make", e.target.value)} />
          <FormInput label="Model No." value={form.modelNo} onChange={(e) => set("modelNo", e.target.value)} />
          <FormInput label="Size / Spec" value={form.size} onChange={(e) => set("size", e.target.value)} className="col-span-2" />
          <FormInput label="Initial quantity" type="number" min="0" value={form.quantity} onChange={(e) => set("quantity", e.target.value)} />
          <FormInput label="Purchase rate" type="number" min="0" value={form.purchasePrice} onChange={(e) => set("purchasePrice", e.target.value)} />
          {!isMetreUnit(form.unit) && (
            <>
              <FormInput
                label="Counted in (optional)"
                value={form.countedUnit}
                onChange={(e) => set("countedUnit", e.target.value)}
                placeholder="e.g. Box"
              />
              <FormInput
                label={`${form.unit || "unit"} per ${form.countedUnit || "counted unit"}`}
                type="number"
                min="0"
                step="0.01"
                value={form.countedUnitSize}
                onChange={(e) => set("countedUnitSize", e.target.value)}
                placeholder="e.g. 6"
              />
            </>
          )}
        </div>
        <p className="mt-2 text-[12px] text-ink-400">
          Code is auto-generated from the category (e.g. VLV-063).{" "}
          {isMetreUnit(form.unit)
            ? "Anything stocked in metres is entered and shown in metres only."
            : "If this material is physically counted in a different unit than it's stocked in (e.g. stocked in Nos but counted in boxes), set both fields above so quantities show both everywhere."}
        </p>
        {saveError && <p className="mt-3 text-[13px] text-neg">{saveError}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setModalOpen(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Create"}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
