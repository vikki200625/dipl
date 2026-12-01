import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { StockTransaction } from "@/server/models/stock-transaction";
import { ledgerSummaryPipeline, type LedgerFilters } from "@/server/services/ledger";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const filters: LedgerFilters = { item: params.get("item") || undefined };
  for (const k of ["product", "warehouse", "project"] as const) {
    const v = params.get(k);
    if (v) filters[k] = v;
  }
  const type = params.get("type");
  if (type) filters.type = type;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const weekAgo = new Date(today.getTime() - 6 * 86400000);

  const [result] = await StockTransaction.aggregate<{
    total: { count: number }[];
    postedToday: { count: number }[];
    lastWeek: { count: number }[];
    byType: { _id: string; count: number }[];
  }>(ledgerSummaryPipeline(filters, today, weekAgo));

  return successResponse({
    total: result?.total[0]?.count ?? 0,
    postedToday: result?.postedToday[0]?.count ?? 0,
    lastWeek: result?.lastWeek[0]?.count ?? 0,
    byType: Object.fromEntries((result?.byType ?? []).map((t) => [t._id, t.count])),
  });
}
