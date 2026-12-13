import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getStockTransferDetail, updateStockTransfer, deleteStockTransfer, TransferError } from "@/server/services/stock-transfer";
import { parseTransferBody, transferInPmScope } from "@/app/api/stock-transfers/route";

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

function pmCanSeeTransfer(user: { role: string; assignedProjects?: unknown[] }, transfer: { fromProject?: unknown; toProject?: unknown }) {
  if (user.role !== "PROJECT_MANAGER") return true;
  const assigned = (user.assignedProjects || []).map(String);
  const fromOk = !transfer.fromProject || assigned.includes(String((transfer.fromProject as { _id: unknown })._id));
  const toOk = !transfer.toProject || assigned.includes(String((transfer.toProject as { _id: unknown })._id));
  return fromOk || toOk;
}

/** Edits a transfer's materials, quantities or either party — an undo-and-redo of its stock movement. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.transfer")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const existing = await getStockTransferDetail(id);
  if (!existing) return errorResponse("Transfer not found", "NOT_FOUND", 404);
  if (!pmCanSeeTransfer(user, existing)) return errorResponse("Transfer not found", "NOT_FOUND", 404);

  const body = await req.json();
  const input = parseTransferBody(body);
  if (!transferInPmScope(user, input)) return errorResponse("Project not found", "NOT_FOUND", 404);

  try {
    const transfer = await updateStockTransfer(id, input, user.id);
    return successResponse(transfer);
  } catch (err) {
    if (err instanceof TransferError) return errorResponse(err.message, "VALIDATION_ERROR", 400);
    throw err;
  }
}

/** Deletes a transfer and reverses its stock movement, as long as nothing downstream already depends on it. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.transfer")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const existing = await getStockTransferDetail(id);
  if (!existing) return errorResponse("Transfer not found", "NOT_FOUND", 404);
  if (!pmCanSeeTransfer(user, existing)) return errorResponse("Transfer not found", "NOT_FOUND", 404);

  try {
    await deleteStockTransfer(id, user.id);
    return successResponse({ ok: true });
  } catch (err) {
    if (err instanceof TransferError) return errorResponse(err.message, "VALIDATION_ERROR", 400);
    throw err;
  }
}
