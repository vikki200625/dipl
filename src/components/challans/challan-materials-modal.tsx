"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ChevronLeft, ChevronRight, FileText, Truck } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Chip } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { inr, qtyDual, shortDate } from "@/lib/format";

export interface ActiveChallan {
  _id: string;
  challanNo: string;
  /** true when this is a raised-but-not-dispatched requirement (no challan yet). */
  pending?: boolean;
  dispatchDate: string;
  source?: "vendor" | "inventory";
  transportMode: string;
  vehicleNumber?: string;
  createdAt: string;
  project: { _id: string; projectId: string; name: string; location?: string };
  inTransit: number;
  requested?: number;
  value: number;
  lines: {
    _id: string;
    productId: string;
    quantity: number;
    deliveryStatus: "in_transit" | "delivered" | "requested";
    material: { name: string; make?: string; size?: string; unit: string; countedUnit?: string; countedUnitSize?: number } | null;
  }[];
}

const PAGE_SIZE = 10;

/** The full material list for one challan, in its own big modal (opened from the active-challans list). */
export function ChallanMaterialsModal({ challan: c, onClose }: { challan: ActiveChallan; onClose: () => void }) {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(c.lines.length / PAGE_SIZE));
  const pageLines = c.lines.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <Modal
      open
      onClose={onClose}
      title={`${c.pending ? "Requested" : c.challanNo} · ${c.project.name}`}
      maxWidth="max-w-5xl"
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 -mt-2 text-[12.5px] text-ink-500">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {c.pending ? (
              <Chip tone="amber">{c.lines.length} requested, not dispatched</Chip>
            ) : (
              <Chip tone="blue">
                {c.inTransit} of {c.lines.length} in transit
              </Chip>
            )}
            <span>{shortDate(c.dispatchDate)}</span>
            <Chip tone="slate">{c.source === "vendor" ? "Vendor delivery" : "From DIPL Godown"}</Chip>
            {!c.pending && (
              <span className="inline-flex items-center gap-1">
                <Truck className="h-3.5 w-3.5" />
                {c.transportMode}
                {c.vehicleNumber ? ` · ${c.vehicleNumber}` : ""}
              </span>
            )}
            {c.project.location && <span>{c.project.location}</span>}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onClose();
                router.push(`/challans/active/${encodeURIComponent(c._id)}`);
              }}
            >
              <ArrowUpRight className="h-3.5 w-3.5" /> Details
            </Button>
            <Link href={`/projects/${c.project._id}`} className="link" onClick={onClose}>
              View project
            </Link>
            {!c.pending && (
              <Link href={`/challans/${c._id}`} className="link inline-flex items-center gap-1" onClick={onClose}>
                <FileText className="h-3.5 w-3.5" /> Open challan
              </Link>
            )}
          </div>
        </div>

        <div className="border border-paper-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px]">
              <thead>
                <tr>
                  <th className="th">Material</th>
                  <th className="th text-right">Qty</th>
                  <th className="th">Status</th>
                </tr>
              </thead>
              <tbody>
                {pageLines.map((l) => (
                  <tr key={l._id}>
                    <td className="td">
                      <div className="text-[13.5px] font-medium text-ink-900">{l.material?.name ?? l.productId}</div>
                      <div className="text-[11.5px] text-ink-400">
                        {l.productId}
                        {l.material?.size && ` · ${l.material.size}`}
                        {l.material?.make && ` · ${l.material.make}`}
                      </div>
                    </td>
                    <td className="tdn">{qtyDual(l.quantity, l.material?.unit, l.material?.name, l.material?.countedUnit, l.material?.countedUnitSize)}</td>
                    <td className="td">
                      {l.deliveryStatus === "requested" ? (
                        <Chip tone="amber">Requested</Chip>
                      ) : l.deliveryStatus === "in_transit" ? (
                        <Chip tone="blue">In transit</Chip>
                      ) : (
                        <Chip tone="green">Delivered</Chip>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pages > 1 && (
            <div className="flex items-center justify-between border-t border-paper-200 px-4 py-2.5">
              <p className="text-[12px] text-ink-500 tnum">
                Page {page} of {pages} · {c.lines.length} materials
              </p>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="p-1.5 text-ink-500 hover:bg-paper-200 hover:text-ink-900 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={page >= pages}
                  onClick={() => setPage((p) => p + 1)}
                  className="p-1.5 text-ink-500 hover:bg-paper-200 hover:text-ink-900 disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          <div className="flex justify-end px-4 py-2.5 border-t border-paper-200 bg-paper-50 text-[13px]">
            <span className="font-semibold text-ink-900 tnum">Total {inr(c.value)}</span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
