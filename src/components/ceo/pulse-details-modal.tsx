"use client";

import Link from "next/link";
import { Modal } from "@/components/ui/modal";
import { Chip } from "@/components/ui/status-badge";
import { inr, inrShort, qty } from "@/lib/format";

export type PulseKind = "dispatches" | "posRaised" | "posDue" | "newProjects" | "issues";

export interface PulseDetails {
  dispatchDetails?: {
    _id: string;
    quantity: number;
    value: number;
    material?: { name: string; size?: string; unit: string } | null;
    project?: { projectId: string; name: string } | null;
  }[];
  posRaisedDetails?: PoDetail[];
  posDueDetails?: PoDetail[];
  newProjectDetails?: { _id: string; projectId: string; name: string; status: string; contractValue?: number }[];
  issueDetails?: {
    _id: string;
    reporterName: string;
    reporterPhone: string;
    description: string;
    createdAt: string;
    photoMimeType?: string;
    project?: { _id: string; projectId: string; name: string } | null;
  }[];
}

interface PoDetail {
  _id: string;
  orderNo: string;
  status: string;
  totalAmount: number;
  vendor?: { vendorName: string } | null;
  project?: { projectId: string; name: string } | null;
  lines?: { quantity: number; unit: string }[];
}

const META: Record<PulseKind, { title: string; empty: string; link: string; linkLabel: string }> = {
  dispatches: { title: "Dispatches today", empty: "No dispatches today.", link: "/dispatches", linkLabel: "All dispatches" },
  posRaised: { title: "POs raised today", empty: "No POs raised today.", link: "/procurement", linkLabel: "All purchase orders" },
  posDue: { title: "Deliveries due today", empty: "No deliveries expected today.", link: "/procurement/incoming", linkLabel: "Logistics" },
  issues: { title: "Open reported issues", empty: "No open issues.", link: "/delivery-issues", linkLabel: "All delivery issues" },
  newProjects: { title: "New projects today", empty: "No new projects today.", link: "/projects", linkLabel: "All projects" },
};

const row = "flex items-center justify-between gap-3 py-2.5 border-b border-paper-100 last:border-0 hover:bg-paper-50 -mx-2 px-2 transition-colors";

/** The day's lists behind the pulse cards — tap a card, see what it counted. Shows up to the latest 10. */
export function PulseDetailsModal({
  kind,
  count,
  data,
  onClose,
}: {
  kind: PulseKind | null;
  count: number;
  data: PulseDetails;
  onClose: () => void;
}) {
  if (!kind) return null;
  const meta = META[kind];
  const list =
    kind === "dispatches"
      ? data.dispatchDetails
      : kind === "posRaised"
        ? data.posRaisedDetails
        : kind === "posDue"
          ? data.posDueDetails
          : kind === "issues"
            ? data.issueDetails
            : data.newProjectDetails;
  const shown = list?.length ?? 0;

  return (
    <Modal open onClose={onClose} title={`${meta.title} (${count})`} maxWidth="max-w-xl">
      {shown === 0 ? (
        <p className="py-8 text-center text-[13px] text-ink-400">{meta.empty}</p>
      ) : (
        <div>
          {kind === "dispatches" &&
            data.dispatchDetails!.map((d) => (
              <div key={d._id} className={row}>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink-900 truncate">
                    {d.material?.name ?? "—"}
                    {d.material?.size && <span className="font-normal text-ink-400"> · {d.material.size}</span>}
                  </div>
                  <div className="text-[11.5px] text-ink-400">
                    {d.project ? `${d.project.projectId} · ${d.project.name}` : "—"} · {qty(d.quantity, d.material?.unit)}
                  </div>
                </div>
                <div className="text-[13px] font-medium text-ink-700 tnum shrink-0">{inr(d.value)}</div>
              </div>
            ))}

          {(kind === "posRaised" || kind === "posDue") &&
            (kind === "posRaised" ? data.posRaisedDetails! : data.posDueDetails!).map((po) => {
              const lines = po.lines ?? [];
              const totalQty = lines.reduce((s, l) => s + (l.quantity || 0), 0);
              const sameUnit = lines.every((l) => l.unit === lines[0]?.unit);
              return (
                <Link key={po._id} href={`/procurement/${po._id}`} className={row}>
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink-900 truncate">{po.orderNo}</div>
                    <div className="text-[11.5px] text-ink-400 truncate">
                      {po.vendor?.vendorName ?? "—"}
                      {po.project && ` · ${po.project.name}`} · {lines.length} item{lines.length !== 1 && "s"} · {totalQty}{" "}
                      {sameUnit ? (lines[0]?.unit ?? "units") : "units"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Chip tone={po.status === "delivered" ? "green" : po.status === "placed" ? "blue" : "amber"}>{po.status}</Chip>
                    <span className="text-[13px] font-medium text-ink-700 tnum">{inr(po.totalAmount)}</span>
                  </div>
                </Link>
              );
            })}

          {kind === "newProjects" &&
            data.newProjectDetails!.map((p) => (
              <Link key={p._id} href={`/projects/${p._id}`} className={row}>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink-900 truncate">{p.name}</div>
                  <div className="text-[11.5px] text-ink-400">{p.projectId}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Chip tone="green">{p.status}</Chip>
                  {p.contractValue != null && <span className="text-[13px] font-medium text-ink-700 tnum">{inrShort(p.contractValue)}</span>}
                </div>
              </Link>
            ))}

          {kind === "issues" &&
            data.issueDetails!.map((i) => (
              <Link key={i._id} href="/delivery-issues" className={`${row} !items-start`}>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink-900">
                    {i.project ? `${i.project.projectId} · ${i.project.name}` : "Project not found"}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-ink-700 line-clamp-2">{i.description}</div>
                  <div className="mt-0.5 text-[11.5px] text-ink-400">
                    {i.reporterName} · {i.reporterPhone} · via WhatsApp{i.photoMimeType ? " · photo attached" : ""}
                  </div>
                </div>
                <span className="shrink-0 text-[11.5px] text-ink-400 whitespace-nowrap">{new Date(i.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
              </Link>
            ))}

          {count > shown && <p className="pt-2 text-[12px] text-ink-400">Showing the latest {shown} of {count}.</p>}
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <Link href={meta.link} className="text-[12.5px] font-medium text-brand-600 hover:text-brand-700">
          {meta.linkLabel} →
        </Link>
      </div>
    </Modal>
  );
}
