"use client";

import { Modal } from "@/components/ui/modal";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Chip, type Tone } from "@/components/ui/status-badge";
import { useFetch } from "@/hooks/use-api";
import { qtyDual, shortDate } from "@/lib/format";

interface ActivityRow {
  _id: string;
  createdAt: string;
  user: string;
  material: { productId: string; name: string; size?: string; unit: string; countedUnit?: string; countedUnitSize?: number } | null;
  label: string;
  detail?: string;
  qtyDelta?: number;
}

const LABEL_TONE: Record<string, Tone> = {
  "Material added": "green",
  "Stock added": "green",
  "Dispatched to project": "slate",
  "Stock transferred": "blue",
  "Delivery confirmed": "slate",
  "Material edited": "slate",
  "Rate edited": "slate",
  "Quantity corrected": "amber",
  "Material removed": "red",
};

/** Every material addition, dispatch, correction and edit, most recent first. */
export function ActivityModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Only fetches once actually open, and doesn't keep polling once closed.
  return open ? <ActivityModalBody onClose={onClose} /> : null;
}

function ActivityModalBody({ onClose }: { onClose: () => void }) {
  const { data, loading, error, page, pages, total, setPage } = useFetch<ActivityRow>("/api/inventory/activity");

  const columns: Column<ActivityRow>[] = [
    {
      key: "createdAt",
      label: "When",
      render: (r) => <span className="whitespace-nowrap text-[12px] text-ink-500">{shortDate(r.createdAt)}</span>,
    },
    {
      key: "material",
      label: "Material",
      render: (r) =>
        r.material ? (
          <div className="min-w-[160px]">
            <div className="font-medium text-ink-900">
              {r.material.name}
              {r.material.size && <span className="text-ink-400"> · {r.material.size}</span>}
            </div>
            <div className="font-mono text-[11px] text-ink-400">{r.material.productId}</div>
          </div>
        ) : (
          <span className="text-ink-400">—</span>
        ),
    },
    {
      key: "label",
      label: "Change",
      render: (r) => (
        <div className="space-y-0.5">
          <Chip tone={LABEL_TONE[r.label] ?? "slate"}>{r.label}</Chip>
          {r.detail && <div className="text-[11px] text-ink-400">{r.detail}</div>}
        </div>
      ),
    },
    {
      key: "qtyDelta",
      label: "Qty",
      className: "text-right",
      render: (r) => {
        if (r.qtyDelta === undefined || !r.material) return <span className="text-ink-400">—</span>;
        const sign = r.qtyDelta > 0 ? "+" : "";
        const tone = r.qtyDelta > 0 ? "text-pos" : r.qtyDelta < 0 ? "text-neg" : "text-ink-500";
        return (
          <span className={`tnum font-medium ${tone}`}>
            {sign}
            {qtyDual(r.qtyDelta, r.material.unit, r.material.name, r.material.countedUnit, r.material.countedUnitSize)}
          </span>
        );
      },
    },
    {
      key: "user",
      label: "By",
      render: (r) => <span className="text-[12px] text-ink-500">{r.user}</span>,
    },
  ];

  return (
    <Modal open onClose={onClose} title="What's changed" maxWidth="max-w-4xl">
      <p className="mb-4 text-[12.5px] text-ink-500">
        Every material addition, dispatch, return, correction and edit, most recent first.
      </p>
      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        emptyMessage="No changes recorded yet."
        pagination={{ page, pages, total, onPageChange: setPage }}
      />
    </Modal>
  );
}
