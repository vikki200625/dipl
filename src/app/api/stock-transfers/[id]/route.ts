import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getStockTransferDetail } from "@/server/services/stock-transfer";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.transfer") && !user.permissions.includes("inventory.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const transfer = await getStockTransferDetail(id);
  if (!transfer) return errorResponse("Transfer not found", "NOT_FOUND", 404);

  if (user.role === "PROJECT_MANAGER") {
    const assigned = (user.assignedProjects || []).map(String);
    const fromOk = !transfer.fromProject || assigned.includes(String((transfer.fromProject as { _id: unknown })._id));
    const toOk = !transfer.toProject || assigned.includes(String((transfer.toProject as { _id: unknown })._id));
    if (!fromOk && !toOk) return errorResponse("Transfer not found", "NOT_FOUND", 404);
  }

  return successResponse(transfer);
}
