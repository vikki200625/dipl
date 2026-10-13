"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FileText, Plus, UserPlus } from "lucide-react";
import { SectionHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { VendorModal } from "@/components/procurement/vendor-modal";
import { usePermission } from "@/hooks/use-permission";
import { apiFetch } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";

interface ProjectOrder {
  _id: string;
  orderNo: string;
  vendor?: { vendorName: string };
  lines: { name: string }[];
  totalAmount: number;
  status: string;
  destination: string;
  expectedDate: string;
  createdAt: string;
}

/** Purchase orders raised for one project, with shortcuts to add a vendor or raise a new order. */
export function ProjectPurchaseOrders({ projectId }: { projectId: string }) {
  const canCreate = usePermission("purchase_order.create");
  const canAddVendor = usePermission("vendor.create");
  const [orders, setOrders] = useState<ProjectOrder[] | null>(null);
  const [vendorOpen, setVendorOpen] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(() => {
    apiFetch(`/api/primary-orders?project=${projectId}&limit=50`).then((j) => j.success && setOrders(j.data));
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <section>
      <SectionHeader
        title="Purchase orders"
        description={
          orders === null
            ? "Loading…"
            : orders.length
              ? `${orders.length} order${orders.length === 1 ? "" : "s"} placed for this project`
              : "No purchase orders for this project yet."
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {canAddVendor && (
              <button type="button" className="btn-ghost !px-2.5 !py-1 !text-[12px]" onClick={() => setVendorOpen(true)}>
                <UserPlus className="h-3.5 w-3.5" /> Add vendor
              </button>
            )}
            {canCreate && (
              <Link
                href={`/procurement/new?destination=project&project=${projectId}`}
                className="btn-primary !px-2.5 !py-1 !text-[12px]"
              >
                <Plus className="h-3.5 w-3.5" /> New purchase order
              </Link>
            )}
          </div>
        }
      />
      {notice && <p className="mb-2 text-[12.5px] text-pos">{notice}</p>}

      {orders && orders.length > 0 && (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Order</th>
                  <th className="th">Vendor</th>
                  <th className="th">Items</th>
                  <th className="th text-right">Amount</th>
                  <th className="th">Expected</th>
                  <th className="th">Status</th>
                  <th className="th" />
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o._id} className="hover:bg-paper-100/80 transition-colors">
                    <td className="td font-mono text-[12px]">{o.orderNo}</td>
                    <td className="td">{o.vendor?.vendorName ?? "—"}</td>
                    <td className="td text-ink-500">
                      {o.lines.length} item{o.lines.length === 1 ? "" : "s"}
                    </td>
                    <td className="tdn">{inr(o.totalAmount)}</td>
                    <td className="td">{shortDate(o.expectedDate)}</td>
                    <td className="td">
                      <StatusBadge status={o.status} />
                    </td>
                    <td className="td text-right">
                      <Link href={`/procurement/${o._id}`} className="link text-[12.5px] inline-flex items-center gap-1">
                        <FileText className="h-3.5 w-3.5" /> View PO
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <VendorModal
        open={vendorOpen}
        onClose={() => setVendorOpen(false)}
        onCreated={(v) => setNotice(`Vendor "${v.vendorName}" added — you can now pick it on a new purchase order.`)}
      />
    </section>
  );
}
