"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Modal } from "@/components/ui/modal";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inr, qty, shortDate } from "@/lib/format";

/** Pulse cards whose detail list is fetched when the dialog opens (or handed in from the page). */
export type MoreKind = "lowStock" | "inTransit" | "totalPos" | "shortages" | "billsPending" | "deleted" | "materialsAdded" | "overBoq";

export interface DeletedItem {
  id: string;
  type: "project" | "purchase_order";
  code: string;
  label: string;
  deletedAt: string;
  deletedBy: string;
  daysLeft: number;
}
export interface OverBoqProject {
  id: string;
  projectId: string;
  name: string;
  items: { name: string; size?: string; unit: string; planned: number; asked: number; over: number }[];
}
export interface AddedItem {
  id: string;
  code: string;
  description: string;
  action: "create" | "adjust";
  quantity: number | null;
  by: string;
  reason: string;
  date: string;
}

const META: Record<MoreKind, { title: string; empty: string; link: string; linkLabel: string; url?: string }> = {
  lowStock: { title: "Low stock items", empty: "Nothing is below its reorder level.", link: "/inventory/low-stock", linkLabel: "Low stock page", url: "/api/materials/low-stock" },
  inTransit: { title: "In transit", empty: "Nothing is on the way to a site.", link: "/dispatches", linkLabel: "All dispatches", url: "/api/dispatches/pending" },
  totalPos: { title: "Purchase orders", empty: "No purchase orders yet.", link: "/procurement", linkLabel: "All purchase orders", url: "/api/primary-orders?limit=10" },
  shortages: { title: "Material shortages", empty: "No open shortages.", link: "/procurement", linkLabel: "Procurement", url: "/api/material-shortages?status=open" },
  billsPending: { title: "Bills pending", empty: "Every delivery has its bill.", link: "/procurement/incoming", linkLabel: "Logistics", url: "/api/primary-orders/bill-pending" },
  deleted: { title: "Deleted in the last 30 days", empty: "Nothing deleted.", link: "/recycle", linkLabel: "Recycle bin" },
  overBoq: { title: "Projects over the BOQ", empty: "Every project is within its BOQ.", link: "/projects", linkLabel: "Projects" },
  materialsAdded: { title: "Materials added today", empty: "Nothing added today.", link: "/inventory/stock-movements", linkLabel: "Stock ledger" },
};

const LIMIT = 10;
const row = "flex items-start justify-between gap-3 py-2.5 border-b border-paper-100 last:border-0 hover:bg-paper-50 -mx-2 px-2 transition-colors";
const sub = "text-[11.5px] text-ink-400";

function Line({ href, title, detail, right }: { href?: string; title: ReactNode; detail?: ReactNode; right?: ReactNode }) {
  const body = (
    <>
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-ink-900">{title}</div>
        {detail && <div className={sub}>{detail}</div>}
      </div>
      {right && <div className="shrink-0 text-right text-[12.5px] text-ink-700 tnum">{right}</div>}
    </>
  );
  return href ? (
    <Link href={href} className={row}>
      {body}
    </Link>
  ) : (
    <div className={row}>{body}</div>
  );
}

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function renderRow(kind: MoreKind, r: Any, i: number): ReactNode {
  const name = (m?: Any) => (m ? `${m.name ?? "—"}${m.size ? ` · ${m.size}` : ""}` : "—");
  switch (kind) {
    case "lowStock":
      return (
        <Line key={i} title={name(r)} detail={`${r.productId} · reorder at ${qty(r.minStock, r.unit)}`} right={<span className="text-neg">{qty(r.quantity, r.unit)} left</span>} />
      );
    case "inTransit":
      return (
        <Line
          key={i}
          href={r.project?._id ? `/projects/${r.project._id}` : undefined}
          title={name(r.material)}
          detail={`${r.project ? `${r.project.projectId} · ${r.project.name}` : "—"} · sent ${shortDate(r.date)}`}
          right={qty(r.quantity, r.material?.unit)}
        />
      );
    case "totalPos":
      return (
        <Line
          key={i}
          href={`/procurement/${r._id}`}
          title={r.orderNo}
          detail={`${r.vendor?.vendorName ?? "—"} · ${r.project?.name ?? "DIPL Godown"} · ${shortDate(r.createdAt)}`}
          right={
            <>
              <Chip tone={r.status === "delivered" ? "green" : r.status === "partial" ? "amber" : "blue"}>{r.status}</Chip>
              <div className="mt-1">{inr(r.totalAmount)}</div>
            </>
          }
        />
      );
    case "shortages":
      return (
        <Line
          key={i}
          href={r.project?._id ? `/projects/${r.project._id}` : undefined}
          title={`${r.name}${r.material?.size ? ` · ${r.material.size}` : ""}`}
          detail={`${r.project ? `${r.project.projectId} · ${r.project.name}` : "—"}${r.expectedDate ? ` · needed by ${shortDate(r.expectedDate)}` : ""}`}
          right={<span className="text-warn">{qty(r.quantity, r.unit)} short</span>}
        />
      );
    case "billsPending":
      return (
        <Line
          key={i}
          href={`/procurement/${r._id}`}
          title={r.orderNo}
          detail={`${r.vendor?.vendorName ?? "—"} · ${r.projectName ?? "DIPL Godown"} · ${r.receivedQty} received, ${r.billedQty} billed`}
          right={<span className="text-warn">{r.daysPending} day{r.daysPending === 1 ? "" : "s"}</span>}
        />
      );
    case "deleted":
      return (
        <Line
          key={i}
          title={`${r.type === "project" ? "Project" : "PO"} ${r.code}`}
          detail={`${r.label} · by ${r.deletedBy} · ${shortDate(r.deletedAt)}`}
          right={`${r.daysLeft} days left`}
        />
      );
    case "overBoq":
      return (
        <Line
          key={i}
          href={`/projects/${r.id}`}
          title={`${r.projectId} · ${r.name}`}
          detail={
            <span className="block space-y-0.5 pt-0.5">
              {r.items.slice(0, 5).map((it: Any, j: number) => (
                <span key={j} className="block">
                  {name(it)}: expected {it.planned}, asked {it.planned}
                  <span className="font-semibold text-neg">+{it.over}</span> {it.unit}
                </span>
              ))}
              {r.items.length > 5 && <span className="block">and {r.items.length - 5} more</span>}
            </span>
          }
          right={<span className="text-neg">{r.items.length} item{r.items.length === 1 ? "" : "s"} over</span>}
        />
      );
    case "materialsAdded":
      return (
        <Line
          key={i}
          title={r.description}
          detail={[r.code, r.action === "create" ? "New material" : "Stock added", r.by, r.reason && r.reason !== "New material" ? r.reason : null]
            .filter(Boolean)
            .join(" · ")}
          right={r.quantity != null ? `+${r.quantity}` : undefined}
        />
      );
  }
}

/** Tap a pulse card → this dialog with the details → link through to the full page. */
export function PulseMoreModal({
  kind,
  onClose,
  deleted,
  added,
  overBoq = [],
}: {
  kind: MoreKind | null;
  onClose: () => void;
  deleted: DeletedItem[];
  added: AddedItem[];
  overBoq?: OverBoqProject[];
}) {
  const [state, setState] = useState<{ kind: MoreKind; rows: Any[] | null; error: string } | null>(null);

  useEffect(() => {
    if (!kind) return;
    const url = META[kind].url;
    if (!url) return;
    let live = true;
    apiFetch(url).then((j) => {
      if (!live) return;
      if (!j.success) return setState({ kind, rows: null, error: j.error?.message ?? "Could not load this list." });
      const d = j.data;
      setState({ kind, rows: Array.isArray(d) ? d : (d?.items ?? []), error: "" });
    });
    return () => {
      live = false;
    };
  }, [kind]);

  if (!kind) return null;
  const meta = META[kind];
  const today = new Date().toDateString();
  const local =
    kind === "deleted" ? deleted : kind === "overBoq" ? overBoq : kind === "materialsAdded" ? added.filter((a) => new Date(a.date).toDateString() === today) : null;
  const fetched = state && state.kind === kind ? state : null;
  const rows: Any[] | null = local ?? fetched?.rows ?? null;
  const error = local ? "" : (fetched?.error ?? "");

  return (
    <Modal open onClose={onClose} title={rows && kind !== "totalPos" ? `${meta.title} (${rows.length})` : meta.title} maxWidth="max-w-xl">
      {error ? (
        <p className="py-8 text-center text-[13px] text-neg">{error}</p>
      ) : rows === null ? (
        <p className="py-8 text-center text-[13px] text-ink-400">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-ink-400">{meta.empty}</p>
      ) : (
        <div>
          {rows.slice(0, LIMIT).map((r, i) => renderRow(kind, r, i))}
          {kind === "totalPos" && <p className="pt-2 text-[12px] text-ink-400">Latest {Math.min(LIMIT, rows.length)} orders.</p>}
          {rows.length > LIMIT && <p className="pt-2 text-[12px] text-ink-400">Showing {LIMIT} of {rows.length}.</p>}
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <Link href={meta.link} className="text-[12.5px] font-medium text-brand-600 hover:text-brand-700">
          Open {meta.linkLabel} →
        </Link>
      </div>
    </Modal>
  );
}
