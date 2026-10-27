"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Modal } from "@/components/ui/modal";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";

interface Overdue {
  _id: string;
  orderNo: string;
  vendor: { _id: string; vendorName: string; contactPerson?: string; phone?: string } | null;
  project: { _id: string; projectId: string; name: string } | null;
  destination: string;
  totalAmount: number;
  status: string;
  expectedDate: string;
  items: number;
  daysOverdue: number;
}

/** Orders past their expected delivery date and still not marked delivered. Fetches fresh on every open. */
export function OverdueDeliveriesModal({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<Overdue[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    apiFetch("/api/primary-orders/overdue").then((j) => (j.success ? setList(j.data) : setError(j.error?.message ?? "Could not load overdue deliveries.")));
  }, []);

  return (
    <Modal open onClose={onClose} title="Overdue deliveries" maxWidth="max-w-3xl">
      <div className="space-y-4">
        <p className="text-[13px] text-ink-500 -mt-1">
          Orders past their expected delivery date that still haven&apos;t been confirmed delivered. Follow up with the vendor, or mark the
          delivery once it arrives from the Procurement page.
        </p>

        {error ? (
          <p className="text-[13px] text-neg">{error}</p>
        ) : !list ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <div key={i} className="h-16 animate-pulse bg-paper-100" />
            ))}
          </div>
        ) : list.length === 0 ? (
          <div className="text-center text-[13px] text-ink-400 py-10">Nothing is overdue — every order is within its expected date.</div>
        ) : (
          <div className="border border-paper-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px]">
                <thead>
                  <tr>
                    <th className="th">Order</th>
                    <th className="th">Vendor</th>
                    <th className="th">Project</th>
                    <th className="th">Expected</th>
                    <th className="th text-right">Overdue by</th>
                    <th className="th text-right">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((o) => (
                    <tr key={o._id}>
                      <td className="td">
                        <div className="text-[12.5px] font-medium text-ink-900">{o.orderNo}</div>
                        <div className="text-[11px] text-ink-400">
                          {o.items} item{o.items === 1 ? "" : "s"} · {o.destination === "project" ? "to project" : "to inventory"}
                        </div>
                      </td>
                      <td className="td">
                        <div className="text-[12.5px] text-ink-900">{o.vendor?.vendorName ?? "—"}</div>
                        {o.vendor?.phone && <div className="text-[11px] text-ink-400">{o.vendor.phone}</div>}
                      </td>
                      <td className="td">
                        {o.project ? (
                          <Link href={`/projects/${o.project._id}`} className="link text-[12.5px]" onClick={onClose}>
                            {o.project.name}
                          </Link>
                        ) : (
                          <span className="text-ink-400">—</span>
                        )}
                      </td>
                      <td className="td whitespace-nowrap">{shortDate(o.expectedDate)}</td>
                      <td className="td text-right">
                        <Chip tone="red">
                          {o.daysOverdue} day{o.daysOverdue === 1 ? "" : "s"}
                        </Chip>
                      </td>
                      <td className="tdn">{inr(o.totalAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end px-4 py-2 border-t border-paper-200 text-[13px]">
              <span className="font-semibold text-ink-900 tnum">Total {inr(list.reduce((s, o) => s + o.totalAmount, 0))}</span>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
