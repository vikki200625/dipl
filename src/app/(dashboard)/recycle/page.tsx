"use client";

import { useCallback, useEffect, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { shortDate } from "@/lib/format";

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

export default function RecyclePage() {
  const [rows, setRows] = useState<DeletedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/api/recycle").then((j) => {
      if (j.success) setRows(j.data);
      else setError(j.error?.message ?? "Could not load deleted items");
      setLoading(false);
    });
  }, []);

  useEffect(() => {
    const id = requestAnimationFrame(() => load());
    return () => cancelAnimationFrame(id);
  }, [load]);

  async function restore(row: DeletedRow) {
    setBusy(row.id);
    setError("");
    const res = await apiPost(`/api/recycle/${row.type}/${row.id}`, {});
    setBusy(null);
    if (res.success === false) return setError(res.error?.message ?? "Could not restore");
    load();
  }

  const columns: Column<DeletedRow>[] = [
    {
      key: "type",
      label: "Type",
      render: (r) => (
        <Chip tone={r.type === "project" ? "slate" : "blue"}>
          {r.type === "project" ? "Project" : "Purchase order"}
        </Chip>
      ),
    },
    {
      key: "label",
      label: "Item",
      render: (r) => (
        <div>
          <div className="font-medium text-ink-900">{r.label}</div>
          <div className="font-mono text-[11px] text-ink-400">{r.code}</div>
        </div>
      ),
    },
    { key: "deletedBy", label: "Deleted by" },
    { key: "approvedBy", label: "Permission given by" },
    { key: "deletedAt", label: "Deleted on", render: (r) => <span className="whitespace-nowrap text-[12px] text-ink-500">{shortDate(r.deletedAt)}</span> },
    {
      key: "daysLeft",
      label: "Days left",
      className: "text-right",
      render: (r) => <span className={r.daysLeft <= 7 ? "tnum font-medium text-neg" : "tnum text-ink-600"}>{r.daysLeft}d</span>,
    },
    {
      key: "restore",
      label: "",
      render: (r) => (
        <Button size="sm" variant="secondary" onClick={() => restore(r)} disabled={busy === r.id}>
          <RotateCcw className="h-3.5 w-3.5" /> {busy === r.id ? "…" : "Restore"}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Records · safety net"
        title="Deleted items"
        description="Projects and purchase orders held for 30 days. Restore them before the window closes."
      />

      {error && <p className="text-[13px] text-neg">{error}</p>}

      <DataTable
        columns={columns}
        data={rows}
        loading={loading}
        onRowClick={undefined}
        emptyMessage="Nothing deleted in the last 30 days."
      />

      <p className="flex items-center gap-1.5 text-[11.5px] text-ink-400">
        <Trash2 className="h-3 w-3" /> Items disappear from this list 30 days after deletion.
      </p>
    </div>
  );
}
