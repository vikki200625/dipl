"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftRight, FolderKanban, Search, Warehouse } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { usePermission } from "@/hooks/use-permission";
import { useFetch } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";
import { NewTransferModal } from "@/components/transfers/new-transfer-modal";

interface ProjectRef {
  projectId: string;
  name: string;
}
interface TransferRow {
  _id: string;
  transferNo: string;
  date: string;
  fromType: "project" | "inventory";
  fromProject?: ProjectRef | null;
  toType: "project" | "inventory";
  toProject?: ProjectRef | null;
  lines: number;
  totalValue: number;
}

function PartyChip({ type, project }: { type: "project" | "inventory"; project?: ProjectRef | null }) {
  const Icon = type === "inventory" ? Warehouse : FolderKanban;
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-700">
      <Icon className="h-3.5 w-3.5 text-ink-400" />
      {type === "inventory" ? "DIPL Godown" : project ? `${project.projectId} · ${project.name}` : "Project"}
    </span>
  );
}

export default function TransfersPage() {
  const router = useRouter();
  const canTransfer = usePermission("inventory.transfer");
  const [open, setOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } = useFetch<TransferRow>("/api/stock-transfers");

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput, setSearch, setPage]);

  const columns: Column<TransferRow>[] = [
    { key: "transferNo", label: "Transfer", render: (r) => <span className="font-mono text-[12.5px]">{r.transferNo}</span> },
    { key: "date", label: "Date", render: (r) => <span className="whitespace-nowrap text-[12.5px] text-ink-500">{shortDate(r.date)}</span> },
    { key: "from", label: "From", render: (r) => <PartyChip type={r.fromType} project={r.fromProject} /> },
    { key: "to", label: "To", render: (r) => <PartyChip type={r.toType} project={r.toProject} /> },
    { key: "lines", label: "Items", className: "text-right", render: (r) => <span className="tnum">{r.lines}</span> },
    { key: "totalValue", label: "Value", className: "text-right", render: (r) => <span className="tnum font-medium">{inr(r.totalValue)}</span> },
  ];

  return (
    <div className="space-y-8">
      <PageHeader
        title="Stock transfers"
        description="Material moved project to project, or project to inventory — each one gets its own transfer document and shows up on the destination's GRN."
        actions={
          canTransfer ? (
            <Button onClick={() => setOpen(true)}>
              <ArrowLeftRight className="h-4 w-4" /> Transfer material
            </Button>
          ) : undefined
        }
      />

      <div className="relative w-full sm:max-w-sm">
        <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
        <input
          type="text"
          placeholder="Search by transfer number…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="field !pl-8"
        />
      </div>

      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        emptyMessage="No stock transfers yet."
        onRowClick={(r) => router.push(`/transfers/${r._id}`)}
        pagination={{ page, pages, total, onPageChange: setPage }}
      />

      {data.length === 0 && !loading && !error && (
        <EmptyState icon={ArrowLeftRight} title="Nothing moved yet" description="Transfers between projects, or back to inventory, will show up here." />
      )}

      <NewTransferModal
        open={open}
        onClose={() => setOpen(false)}
        onCreated={(id) => {
          setOpen(false);
          refetch();
          router.push(`/transfers/${id}`);
        }}
      />
    </div>
  );
}
