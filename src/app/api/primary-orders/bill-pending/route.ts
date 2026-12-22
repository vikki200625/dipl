import { connectDB } from "@/server/db/connection";
import { PrimaryOrder } from "@/server/models/primary-order";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { billStatusFor } from "@/server/services/bill-status";
import "@/server/models/vendor";
import "@/server/models/project";

/**
 * Orders where goods have arrived but no bill covers them yet — the reminder list.
 * Oldest delivery first, so the longest-waiting bill is at the top.
 */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const orders = await PrimaryOrder.find({ isDeleted: { $ne: true }, status: { $in: ["partial", "delivered"] } })
    .populate("vendor", "vendorName")
    .populate("project", "projectId name")
    .select("orderNo vendor project destination status lines totalAmount deliveredAt updatedAt balanceExpectedDate")
    .sort({ updatedAt: 1 })
    .limit(500)
    .lean<
      {
        _id: unknown;
        orderNo: string;
        vendor?: { _id: unknown; vendorName: string } | null;
        project?: { name: string } | null;
        destination: string;
        status: string;
        totalAmount: number;
        deliveredAt?: Date;
        updatedAt: Date;
        lines: { lineId?: string; quantity?: number; receivedQty?: number }[];
      }[]
    >();

  const status = await billStatusFor(orders);
  const now = Date.now();
  const rows = orders
    .filter((o) => status.get(String(o._id))?.pending)
    .map((o) => {
      const s = status.get(String(o._id))!;
      const since = new Date(o.deliveredAt ?? o.updatedAt);
      return {
        _id: String(o._id),
        orderNo: o.orderNo,
        vendor: o.vendor ? { _id: String(o.vendor._id), vendorName: o.vendor.vendorName } : null,
        destination: o.destination,
        projectName: o.project?.name,
        status: o.status,
        receivedQty: s.receivedQty,
        billedQty: s.billedQty,
        billCount: s.billCount,
        since,
        daysPending: Math.max(0, Math.floor((now - since.getTime()) / 86_400_000)),
      };
    });
  return successResponse(rows);
}
