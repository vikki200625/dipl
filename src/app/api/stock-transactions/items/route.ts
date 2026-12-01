import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { StockTransaction } from "@/server/models/stock-transaction";
import { ledgerItemsPipeline, type LedgerFilters, type LedgerItem } from "@/server/services/ledger";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/** Distinct items present in the ledger — the source for the item filter dropdown. */
export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const filters: LedgerFilters = {};
  const project = params.get("project");
  if (project) filters.project = project;
  const type = params.get("type");
  if (type) filters.type = type;

  const items = await StockTransaction.aggregate<LedgerItem>(ledgerItemsPipeline(filters));
  return successResponse(items);
}
