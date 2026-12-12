import { connectDB } from "@/server/db/connection";
import { PrimaryOrder } from "@/server/models/primary-order";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

interface AggregateRow {
  count: number;
  placed: number;
  partial: number;
  delivered: number;
  value: number;
}

/**
 * Lifetime totals for the Purchase orders list: every non-deleted order that
 * was actually issued (drafts excluded). Value is the figure printed on the PO —
 * line total plus freight, then GST — matching purchaseOrderTotals() on the client.
 *
 *   count     = every issued PO (placed + partial + delivered)
 *   placed    = awaiting delivery, incl. partially received ("open")
 *   partial   = some items received, not all
 *   delivered = everything received
 */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const draftCount = await PrimaryOrder.countDocuments({ isDeleted: { $ne: true }, status: "draft" });

  const [row] = await PrimaryOrder.aggregate<AggregateRow>([
    { $match: { isDeleted: { $ne: true }, status: { $in: ["placed", "partial", "delivered"] } } },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        placed: { $sum: { $cond: [{ $ne: ["$status", "delivered"] }, 1, 0] } },
        partial: { $sum: { $cond: [{ $eq: ["$status", "partial"] }, 1, 0] } },
        delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
        value: {
          $sum: {
            $multiply: [
              { $add: ["$totalAmount", { $ifNull: ["$freight", 0] }] },
              { $add: [1, { $divide: [{ $ifNull: ["$gstPercent", 18] }, 100] }] },
            ],
          },
        },
      },
    },
  ]);

  return successResponse({
    count: row?.count ?? 0,
    placed: row?.placed ?? 0,
    partial: row?.partial ?? 0,
    delivered: row?.delivered ?? 0,
    draft: draftCount,
    value: row?.value ?? 0,
  });
}
