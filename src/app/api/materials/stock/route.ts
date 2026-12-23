import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/** Free godown stock for the given materials: ?ids=a,b,c → { [materialId]: quantity }. */
export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.view") && !user.permissions.includes("purchase_order.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").filter((i) => mongoose.isValidObjectId(i)).slice(0, 500);
  const logs = await InventoryLog.find({ material: { $in: ids } })
    .select("material quantityToDispatch")
    .lean<{ material: unknown; quantityToDispatch: number }[]>();
  const stock: Record<string, number> = Object.fromEntries(ids.map((i) => [i, 0]));
  for (const l of logs) stock[String(l.material)] = l.quantityToDispatch ?? 0;
  return successResponse(stock);
}
