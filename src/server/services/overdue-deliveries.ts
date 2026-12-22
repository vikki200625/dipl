import { PrimaryOrder } from "@/server/models/primary-order";
import "@/server/models/vendor";
import "@/server/models/project";

/**
 * Orders past their expected delivery date that still haven't been marked
 * delivered — the vendor-side equivalent of a challan that never arrived.
 */
export async function getOverdueDeliveries() {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  // After a partial delivery the date that counts is the one given for the pending items.
  const orders = await PrimaryOrder.find({
    status: { $ne: "delivered" },
    $or: [
      { balanceExpectedDate: { $lt: todayStart } },
      { balanceExpectedDate: { $exists: false }, expectedDate: { $lt: todayStart } },
      { balanceExpectedDate: null, expectedDate: { $lt: todayStart } },
    ],
  })
    .populate("vendor", "vendorName contactPerson phone")
    .populate("project", "projectId name")
    .select("orderNo vendor project destination totalAmount status expectedDate balanceExpectedDate lines")
    .sort({ expectedDate: 1 })
    .lean<
      {
        _id: unknown;
        orderNo: string;
        vendor: { _id: unknown; vendorName: string; contactPerson?: string; phone?: string } | null;
        project: { _id: unknown; projectId: string; name: string } | null;
        destination: string;
        totalAmount: number;
        status: string;
        expectedDate: Date;
        balanceExpectedDate?: Date | null;
        lines: { name: string }[];
      }[]
    >();

  const now = Date.now();
  return orders.map((o) => ({
    _id: String(o._id),
    orderNo: o.orderNo,
    vendor: o.vendor ? { ...o.vendor, _id: String(o.vendor._id) } : null,
    project: o.project ? { ...o.project, _id: String(o.project._id) } : null,
    destination: o.destination,
    totalAmount: o.totalAmount,
    status: o.status,
    expectedDate: o.balanceExpectedDate ?? o.expectedDate,
    items: o.lines.length,
    daysOverdue: Math.max(1, Math.ceil((now - new Date(o.balanceExpectedDate ?? o.expectedDate).getTime()) / 86_400_000)),
  }));
}

export type OverdueDelivery = Awaited<ReturnType<typeof getOverdueDeliveries>>[number];
