import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getStockTransferDetail, updateStockTransfer, deleteStockTransfer, TransferError } from "@/server/services/stock-transfer";
import { parseTransferBody, transferInPmScope } from "@/app/api/stock-transfers/route";
import { presentFor } from "@/server/services/project-access";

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

  if (!pmCanSeeTransfer(user, transfer)) return errorResponse("Transfer not found", "NOT_FOUND", 404);

  return successResponse(presentFor(user, transfer));
}

type Party = { fromType?: string; fromProject?: unknown; toType?: string; toProject?: unknown };
type ScopedUser = { role: string; assignedProjects?: unknown[] };

const projectIdOf = (p: unknown) => (p ? String((p as { _id?: unknown })._id ?? p) : undefined);

/** Project Managers see a transfer when one of their own projects is on either side. The godown side counts for nobody. */
function pmCanSeeTransfer(user: ScopedUser, transfer: Party) {
  if (user.role !== "PROJECT_MANAGER") return true;
  const assigned = (user.assignedProjects || []).map(String);
  return [transfer.fromProject, transfer.toProject].some((p) => !!p && assigned.includes(projectIdOf(p)!));
}

/** They may change only what they could have raised themselves: out of their own project, into the godown or another of theirs. */
function pmCanChangeTransfer(user: ScopedUser, transfer: Party) {
  return transferInPmScope(user, {
    fromType: transfer.fromProject ? "project" : "inventory",
    fromProject: projectIdOf(transfer.fromProject),
    toType: transfer.toProject ? "project" : "inventory",
    toProject: projectIdOf(transfer.toProject),
    lines: [],
  });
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
  if (!pmCanChangeTransfer(user, existing))
    return errorResponse("Only transfers out of your own projects can be changed", "FORBIDDEN", 403);

  const body = await req.json();
  const input = parseTransferBody(body);
  if (!transferInPmScope(user, input)) return errorResponse("Project not found", "NOT_FOUND", 404);

  try {
    const transfer = await updateStockTransfer(id, input, user.id);
    return successResponse(presentFor(user, transfer));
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
  if (!pmCanChangeTransfer(user, existing))
    return errorResponse("Only transfers out of your own projects can be changed", "FORBIDDEN", 403);

  try {
    await deleteStockTransfer(id, user.id);
    return successResponse({ ok: true });
  } catch (err) {
    if (err instanceof TransferError) return errorResponse(err.message, "VALIDATION_ERROR", 400);
    throw err;
  }
}
