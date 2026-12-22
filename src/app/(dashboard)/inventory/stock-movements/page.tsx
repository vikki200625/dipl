"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { clsx } from "clsx";
import { ChevronDown, Plus, X } from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { KpiCard } from "@/components/ui/kpi-card";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Modal } from "@/components/ui/modal";
import { FormInput, FormSelect, FormTextarea } from "@/components/ui/form-field";
import { Chip, type Tone } from "@/components/ui/status-badge";
import { useFetch, apiFetch, apiPost } from "@/hooks/use-api";
import { usePermissions } from "@/hooks/use-permission";
import { inrText, priceBandText, qty } from "@/lib/format";
import { mulTexts } from "@/lib/exact-money";

interface Txn {
  _id: string;
  type: string;
  quantity: number;
  previousQuantity?: number;
  newQuantity?: number;
  notes?: string;
  createdAt: string;
  source?: "ledger" | "site";
  billingType?: "billable" | "non-billable";
  issueSource?: "vendor" | "inventory";
  inTransit?: boolean;
  sku?: string;
  itemName?: string;
  itemSize?: string;
  vendorName?: string;
  invoiceId?: string;
  invoiceNo?: string;
  receivedBy?: string;
  challanId?: string;
  challanNo?: string;
  transferId?: string;
  transferNo?: string;
  fromProjectName?: string;
  unit?: string;
  rate?: number;
  value?: number;
  /** Exact rate / value as stored decimal text; absent on rows saved before exact values existed. */
  rateExact?: string;
  valueExact?: string;
  priceBands?: { rate: number; quantity: number; value: number; rateExact?: string; valueExact?: string }[];
  product?: { sku: string; name: string; size?: string; unit: string; purchasePrice?: number };
  warehouse?: { name: string };
  project?: { projectId: string; name: string };
  createdBy?: { name: string };
}

interface LedgerItem {
  code: string;
  name: string;
  count: number;
}

const MOVE_TYPES: Record<string, { label: string; tone: Tone; permission: string; site?: boolean }> = {
  purchase: { label: "Warehouse receipt", tone: "green", permission: "inventory.receive" },
  stock_in: { label: "Stock in", tone: "green", permission: "inventory.receive" },
  stock_out: { label: "Stock out", tone: "slate", permission: "inventory.issue" },
  site_issue: { label: "Dispatch to site", tone: "blue", permission: "inventory.issue", site: true },
  consumed: { label: "Consumed at site", tone: "violet", permission: "inventory.issue", site: true },
  site_return: { label: "Returned to store", tone: "amber", permission: "inventory.receive", site: true },
  transfer: { label: "Transfer out", tone: "blue", permission: "inventory.transfer" },
  adjustment: { label: "Count adjustment", tone: "slate", permission: "inventory.adjust" },
  damaged: { label: "Damaged", tone: "red", permission: "inventory.adjust" },
  lost: { label: "Lost", tone: "red", permission: "inventory.adjust" },
};

interface Option {
  _id: string;
  name?: string;
  sku?: string;
  projectId?: string;
  unit?: string;
}

const empty = { type: "purchase", product: "", warehouse: "", project: "", quantity: "", notes: "" };

function NewMovementModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const perms = usePermissions();
  const [form, setForm] = useState(empty);
  const [products, setProducts] = useState<Option[]>([]);
  const [warehouses, setWarehouses] = useState<Option[]>([]);
  const [projects, setProjects] = useState<Option[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    apiFetch("/api/products?limit=100&sort=sku").then((j) => j.success && setProducts(j.data));
    apiFetch("/api/warehouses?limit=100&sort=name").then((j) => j.success && setWarehouses(j.data));
    apiFetch("/api/projects?limit=100&sort=projectId").then((j) => j.success && setProjects(j.data));
  }, [open]);

  const allowed = Object.entries(MOVE_TYPES).filter(([, m]) => perms.includes(m.permission));
  const meta = MOVE_TYPES[form.type];
  const unit = products.find((p) => p._id === form.product)?.unit;
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function save() {
    if (!form.product || !form.warehouse || !form.quantity) return setError("Product, warehouse and quantity are required.");
    if (meta?.site && !form.project) return setError("Choose the project this site movement belongs to.");
    setSaving(true);
    setError("");
    const res = await apiPost("/api/stock-transactions", {
      ...form,
      quantity: Number(form.quantity),
      project: meta?.site ? form.project : undefined,
    });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not post the movement.");
    setForm(empty);
    onSaved();
  }

  return (
    <Modal open={open} onClose={onClose} title="Post a movement" maxWidth="max-w-xl">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <FormSelect label="Movement" required value={form.type} onChange={set("type")} className="sm:col-span-2">
          {allowed.map(([k, m]) => (
            <option key={k} value={k}>
              {m.label}
            </option>
          ))}
        </FormSelect>
        <FormSelect label="SKU" required value={form.product} onChange={set("product")} className="sm:col-span-2">
          <option value="">Select SKU</option>
          {products.map((p) => (
            <option key={p._id} value={p._id}>
              {p.sku} · {p.name}
            </option>
          ))}
        </FormSelect>
        <FormSelect label={meta?.site ? "Store it moves from / to" : "Warehouse"} required value={form.warehouse} onChange={set("warehouse")}>
          <option value="">Select warehouse</option>
          {warehouses.map((w) => (
            <option key={w._id} value={w._id}>
              {w.name}
            </option>
          ))}
        </FormSelect>
        <FormInput
          label={form.type === "adjustment" ? `New counted quantity${unit ? ` (${unit})` : ""}` : `Quantity${unit ? ` (${unit})` : ""}`}
          required
          type="number"
          min={0}
          value={form.quantity}
          onChange={set("quantity")}
        />
        {meta?.site && (
          <FormSelect label="Project" required value={form.project} onChange={set("project")} className="sm:col-span-2">
            <option value="">Select project</option>
            {projects.map((p) => (
              <option key={p._id} value={p._id}>
                {p.projectId} · {p.name}
              </option>
            ))}
          </FormSelect>
        )}
        <FormTextarea label="Reference / notes" value={form.notes} onChange={set("notes")} className="sm:col-span-2" placeholder="Invoice no, challan, reason…" />
      </div>
      <p className="mt-3 text-[12px] text-ink-400">
        Movements are append-only. To correct a mistake, post a new movement that reverses it.
      </p>
      {error && <p className="mt-3 text-[13px] text-neg">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? "Posting…" : "Post movement"}
        </Button>
      </div>
    </Modal>
  );
}

function StockLedgerPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const projectId = searchParams.get("project") ?? "";
  const perms = usePermissions();
  const canPost = Object.values(MOVE_TYPES).some((m) => perms.includes(m.permission));
  const [type, setType] = useState("");
  const [item, setItem] = useState("");
  const [itemOpen, setItemOpen] = useState(false);
  const [itemSearch, setItemSearch] = useState("");
  const [items, setItems] = useState<LedgerItem[]>([]);
  const [projectCode, setProjectCode] = useState("");
  const itemMenuRef = useRef<HTMLDivElement>(null);
  const [modal, setModal] = useState(false);
  const [summary, setSummary] = useState<{ total: number; postedToday: number; lastWeek: number; byType: Record<string, number> } | null>(null);

  const extra = useMemo(
    () => ({ type, item, ...(projectId ? { project: projectId } : {}) }),
    [type, item, projectId]
  );
  const { data, loading, error, page, pages, total, setPage, refetch } = useFetch<Txn>("/api/stock-transactions", extra);

  const loadSummary = useCallback(() => {
    const params = new URLSearchParams();
    if (type) params.set("type", type);
    if (item) params.set("item", item);
    if (projectId) params.set("project", projectId);
    apiFetch(`/api/stock-transactions/summary?${params}`).then((j) => j.success && setSummary(j.data));
  }, [type, item, projectId]);
  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  // The dropdown lists every item present in the ledger (scoped to the project
  // when opened from one), independent of the currently selected item.
  const loadItems = useCallback(() => {
    const params = new URLSearchParams();
    if (projectId) params.set("project", projectId);
    apiFetch(`/api/stock-transactions/items?${params}`).then((j) => j.success && setItems(j.data));
    if (projectId) {
      apiFetch(`/api/projects/${projectId}`).then((j) => j.success && setProjectCode(j.data?.projectId ?? ""));
    }
  }, [projectId]);
  useEffect(() => {
    loadItems();
  }, [loadItems]);

  useEffect(() => {
    if (!itemOpen) return;
    function onClick(e: MouseEvent) {
      if (itemMenuRef.current && !itemMenuRef.current.contains(e.target as Node)) setItemOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [itemOpen]);

  const typesInUse = summary ? Object.keys(summary.byType).length : 0;
  const siteMoves = summary ? (summary.byType.site_issue ?? 0) + (summary.byType.consumed ?? 0) + (summary.byType.site_return ?? 0) : 0;

  const columns: Column<Txn>[] = [
    {
      key: "createdAt",
      label: "Date & time",
      render: (r) => (
        <span className="tnum whitespace-nowrap text-ink-600">
          {new Date(r.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
        </span>
      ),
    },
    {
      key: "type",
      label: "Type",
      render: (r) => (
        <div className="flex items-center gap-1.5">
          <Chip tone={MOVE_TYPES[r.type]?.tone ?? "slate"}>{MOVE_TYPES[r.type]?.label ?? r.type}</Chip>
          {r.billingType === "non-billable" && (
            <Chip tone="green">Non-billable · {r.issueSource === "vendor" ? "Vendor" : "DIPL Godown"}</Chip>
          )}
          {r.inTransit && <span className="whitespace-nowrap text-[10px] text-ink-400">in transit</span>}
        </div>
      ),
    },
    {
      key: "product",
      label: "SKU",
      render: (r) => (
        <div className="min-w-[180px]">
          <div className="font-mono text-[11.5px] text-ink-700">{r.sku ?? r.product?.sku}</div>
          <div className="text-[12px] text-ink-500 truncate max-w-[260px]">
            {r.itemName ?? r.product?.name}
            {(r.itemSize ?? r.product?.size) && <span className="text-ink-400"> · {r.itemSize ?? r.product?.size}</span>}
          </div>
        </div>
      ),
    },
    {
      key: "project",
      label: "Project",
      render: (r) => (r.project ? <span className="font-mono text-[12px] whitespace-nowrap">{r.project.projectId}</span> : <span className="text-ink-400">—</span>),
    },
    { key: "quantity", label: "Qty", className: "text-right", render: (r) => <span className="tnum">{qty(r.quantity, r.unit ?? r.product?.unit)}</span> },
    {
      key: "rate",
      label: "Rate",
      className: "text-right",
      // Exact lot slices behind the movement — never a blended average rate.
      render: (r) => {
        const bands = priceBandText(r.priceBands);
        if (bands) return <span className="tnum whitespace-nowrap text-ink-500">{bands}</span>;
        if (r.priceBands?.length === 1) return <span className="tnum text-ink-500">{inrText(r.priceBands[0].rateExact, r.priceBands[0].rate)}</span>;
        return <span className="tnum text-ink-500">{inrText(r.rateExact, r.rate ?? r.product?.purchasePrice ?? 0)}</span>;
      },
    },
    {
      key: "value",
      label: "Value",
      className: "text-right",
      render: (r) => (
        <span className="tnum font-medium">
          {r.valueExact || r.value !== undefined
            ? inrText(r.valueExact, r.value)
            : inrText(mulTexts(r.quantity, r.product?.purchasePrice ?? 0))}
        </span>
      ),
    },
    {
      key: "route",
      label: "From → To",
      render: (r) => {
        // Site movements carry no warehouse on the row (the stock left the
        // godown); only show a named warehouse when the lot recorded one.
        const wh = r.warehouse?.name ?? "DIPL Godown";
        const site = r.project ? `Site · ${r.project.projectId}` : "";
        // Where it actually came from: the vendor, the project it was transferred
        // from, or the warehouse — never a generic placeholder when we know it.
        let from: string;
        if (r.type === "site_return" || r.type === "consumed") from = site || "Site";
        else if (r.transferNo || r.transferId) from = r.fromProjectName ? `Transfer · ${r.fromProjectName}` : "Transfer · DIPL Godown";
        else if (r.issueSource === "vendor") from = r.vendorName ?? "Vendor";
        else if (r.type === "purchase") from = r.vendorName ?? "Supplier";
        else from = wh;
        const toMap: Record<string, string> = {
          purchase: wh,
          stock_in: wh,
          stock_out: "—",
          site_issue: site,
          consumed: "Installed",
          site_return: wh,
          transfer: "Other store",
          adjustment: "Count",
          damaged: "Written off",
          lost: "Written off",
        };
        const to = toMap[r.type] ?? (r.project ? site : "—");
        return (
          <span className="whitespace-nowrap text-[12px] text-ink-600">
            {from} <span className="text-ink-400">→</span> {to}
          </span>
        );
      },
    },
    {
      key: "receivedBy",
      label: "Received by",
      render: (r) => <span className="whitespace-nowrap text-[12px]">{r.receivedBy || "—"}</span>,
    },
    { key: "user", label: "User", render: (r) => <span className="whitespace-nowrap text-[12px]">{r.createdBy?.name ?? "—"}</span> },
    {
      key: "notes",
      label: "Reference",
      render: (r) => {
        // Document link by provenance: invoice first, then the stock transfer,
        // then the generated challan; free-text notes only as the fallback.
        if (r.invoiceNo && r.invoiceId)
          return (
            <Link href={`/invoices?invoice=${r.invoiceId}`} className="link font-mono text-[12px] whitespace-nowrap">
              {r.invoiceNo}
            </Link>
          );
        if (r.transferNo && r.transferId)
          return (
            <Link href={`/transfers/${r.transferId}`} className="link font-mono text-[12px] whitespace-nowrap">
              {r.transferNo}
            </Link>
          );
        if (r.challanNo && r.challanId)
          return (
            <Link href={`/challans/${r.challanId}`} className="link font-mono text-[12px] whitespace-nowrap">
              {r.challanNo}
            </Link>
          );
        if (r.transferNo) return <span className="font-mono text-[12px] text-ink-500">{r.transferNo}</span>;
        return <span className="text-[12px] text-ink-500">{r.notes || "—"}</span>;
      },
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Immutable ledger"
        title="Every movement, still visible"
        description="Received, dispatched, consumed, returned — each writes one append-only row: who, when, which SKU, quantity, rate and value. Nothing here is updated or deleted. A correction is a new row, and both stay."
        actions={
          canPost && (
            <Button onClick={() => setModal(true)}>
              <Plus className="h-4 w-4" /> Post movement
            </Button>
          )
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="Total transactions" value={summary?.total ?? "—"} subtitle="append-only — corrections are new entries" />
        <KpiCard
          title="Site movements"
          value={siteMoves}
          subtitle={summary?.total ? `${Math.round((siteMoves / summary.total) * 100)}% dispatch, consumption or return` : undefined}
        />
        <KpiCard title="Movement types in use" value={`${typesInUse} of ${Object.keys(MOVE_TYPES).length}`} subtitle="distinct types recorded" />
        <KpiCard title="Posted today" value={summary?.postedToday ?? "—"} subtitle={`${summary?.lastWeek ?? 0} in the last 7 days`} />
      </div>

      <section>
        <SectionHeader
          title="Ledger"
          description="Newest first."
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              {[["", "All"], ...Object.entries(MOVE_TYPES).filter(([k]) => summary?.byType[k]).map(([k, m]) => [k, m.label])].map(([k, label]) => (
                <button
                  key={k || "all"}
                  type="button"
                  onClick={() => {
                    setType(k);
                    setPage(1);
                  }}
                  className={clsx(
                    "px-2.5 py-1.5 text-[12px] font-medium border transition-colors",
                    type === k ? "bg-ink-900 text-paper-50 border-ink-900" : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
                  )}
                >
                  {label}
                  {k && <span className="tnum opacity-60"> {summary?.byType[k]}</span>}
                </button>
              ))}

              {projectId && (
                <span className="inline-flex items-center gap-1 rounded border border-paper-300 bg-paper-50 px-2 py-1.5 text-[12px] text-ink-600">
                  Project · {projectCode || "scoped"}
                  <button
                    type="button"
                    aria-label="Clear project filter"
                    onClick={() => {
                      setProjectCode("");
                      router.push("/inventory/stock-movements");
                    }}
                    className="text-ink-400 hover:text-ink-900"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}

              {/* Item-specific filter: dynamic list of every item in the ledger. */}
              <div className="relative" ref={itemMenuRef}>
                <button
                  type="button"
                  onClick={() => setItemOpen((o) => !o)}
                  aria-expanded={itemOpen}
                  className="inline-flex items-center gap-1.5 border border-paper-300 bg-paper-50 px-2.5 py-1.5 text-[12px] font-medium text-ink-600 hover:text-ink-900"
                >
                  <span className="max-w-[180px] truncate font-mono">{item || "All items"}</span>
                  <ChevronDown className={clsx("h-3.5 w-3.5 transition-transform", itemOpen && "rotate-180")} />
                </button>
                {itemOpen && (
                  <div className="card absolute right-0 z-30 mt-2 w-72 overflow-hidden shadow-lift">
                    <div className="border-b border-paper-200 p-2">
                      <input
                        type="search"
                        autoFocus
                        value={itemSearch}
                        onChange={(e) => setItemSearch(e.target.value)}
                        placeholder="Search items…"
                        className="field !py-1.5 !text-[12.5px]"
                      />
                    </div>
                    <div className="max-h-80 overflow-y-auto py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setItem("");
                          setItemOpen(false);
                          setPage(1);
                        }}
                        className={clsx(
                          "flex w-full items-center px-3 py-2 text-left text-[12.5px] hover:bg-paper-100",
                          !item ? "font-semibold text-ink-900" : "text-ink-600"
                        )}
                      >
                        All items
                      </button>
                      {items
                        .filter((i) => !itemSearch || `${i.code} ${i.name ?? ""}`.toLowerCase().includes(itemSearch.toLowerCase()))
                        .map((i) => (
                          <button
                            key={i.code}
                            type="button"
                            onClick={() => {
                              setItem(i.code);
                              setItemOpen(false);
                              setPage(1);
                            }}
                            className={clsx(
                              "flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] hover:bg-paper-100",
                              item === i.code ? "bg-paper-100 font-semibold text-ink-900" : "text-ink-600"
                            )}
                          >
                            <span className="min-w-0 flex-1 truncate">
                              <span className="font-mono">{i.code}</span>
                              {i.name && <span className="ml-1.5 text-ink-400">· {i.name}</span>}
                            </span>
                            <span className="tnum shrink-0 text-[11px] text-ink-400">{i.count}</span>
                          </button>
                        ))}
                      {items.length === 0 && (
                        <div className="px-3 py-4 text-center text-[12px] text-ink-400">No items in the ledger.</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          }
        />
        <DataTable
          columns={columns}
          data={data}
          loading={loading}
        error={error}
          emptyMessage="No movements posted yet."
          pagination={{ page, pages, total, onPageChange: setPage }}
        />
      </section>

      <NewMovementModal
        open={modal}
        onClose={() => setModal(false)}
        onSaved={() => {
          setModal(false);
          refetch();
          loadSummary();
          loadItems();
        }}
      />
    </div>
  );
}

// useSearchParams needs a Suspense boundary so this route can still prerender.
export default function StockLedgerPageRoot() {
  return (
    <Suspense fallback={<div className="card-pad text-[13px] text-ink-400">Loading ledger…</div>}>
      <StockLedgerPage />
    </Suspense>
  );
}
