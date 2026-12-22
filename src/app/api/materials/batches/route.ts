import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { StockLot } from "@/server/models/stock-lot";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/**
 * The price batches still in the godown for each material, oldest first (the order
 * stock leaves in), plus the latest rate for anything beyond them — so an estimate is
 * costed batch by batch instead of quantity × latest price.
 *   GET /api/materials/batches?ids=<id>,<id>
 */
export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const ids = [...new Set((req.nextUrl.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()))]
    .filter((s) => mongoose.isValidObjectId(s))
    .slice(0, 500)
    .map((s) => new mongoose.Types.ObjectId(s));
  if (ids.length === 0) return successResponse({});

  const [lots, logs] = await Promise.all([
    StockLot.find({ material: { $in: ids }, remaining: { $gt: 0 } })
      .sort({ receivedAt: 1, createdAt: 1, _id: 1 })
      .select("material remaining rate rateExact referenceNo")
      .lean<{ material: unknown; remaining: number; rate: number; rateExact?: string; referenceNo?: string }[]>(),
    InventoryLog.find({ material: { $in: ids } })
      .select("material purchasePrice purchasePriceExact")
      .lean<{ material: unknown; purchasePrice?: number; purchasePriceExact?: string }[]>(),
  ]);

  const out: Record<string, { latest: string | null; bands: { quantity: number; rate: string; ref?: string }[] }> = {};
  for (const id of ids) out[String(id)] = { latest: null, bands: [] };
  for (const l of logs) {
    const latest = l.purchasePriceExact ?? (l.purchasePrice != null ? String(l.purchasePrice) : null);
    out[String(l.material)].latest = latest;
  }
  for (const l of lots) out[String(l.material)].bands.push({ quantity: l.remaining, rate: l.rateExact ?? String(l.rate), ref: l.referenceNo });
  return successResponse(out);
}
