import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { PrimaryOrder } from "@/server/models/primary-order";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { parsePieces, PIECES_ERROR } from "@/lib/pieces";
import { receiveDelivery, DeliveryError, type ReceiveLineInput } from "@/server/services/deliveries";

interface Body {
  lines?: { lineId?: string; quantity?: unknown; pieces?: unknown }[];
  challanNumber?: string;
  receivedBy?: string;
  receivedAt?: string;
  invoiceId?: string;
  balanceExpectedDate?: string;
}

/**
 * Record a (possibly partial) delivery against a purchase order.
 * Body: { lines: [{ lineId, quantity, pieces? }], challanNumber?, receivedBy?, receivedAt?, invoiceId? }
 * Omit `lines` to receive everything still outstanding.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.receive")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = (await req.json().catch(() => ({}))) as Body;

  if (Array.isArray(body.lines) && body.lines.some((l) => parsePieces(l?.pieces) === null)) return errorResponse(PIECES_ERROR, "VALIDATION_ERROR", 400);
  const lines: ReceiveLineInput[] | undefined = Array.isArray(body.lines)
    ? body.lines
        .filter((l) => l && typeof l.lineId === "string")
        .map((l) => ({ lineId: String(l.lineId), quantity: Number(l.quantity ?? 0), pieces: parsePieces(l.pieces) ?? undefined }))
    : undefined;

  const receivedAt = body.receivedAt ? new Date(String(body.receivedAt)) : undefined;
  if (receivedAt && Number.isNaN(receivedAt.getTime()))
    return errorResponse("Invalid date received", "VALIDATION_ERROR", 400);

  const balanceExpectedDate = body.balanceExpectedDate ? new Date(String(body.balanceExpectedDate)) : undefined;
  if (balanceExpectedDate && Number.isNaN(balanceExpectedDate.getTime()))
    return errorResponse("Invalid date for the pending items", "VALIDATION_ERROR", 400);

  try {
    const result = await receiveDelivery({
      orderId: id,
      lines,
      challanNumber: typeof body.challanNumber === "string" ? body.challanNumber : undefined,
      receivedBy: typeof body.receivedBy === "string" ? body.receivedBy : undefined,
      receivedAt,
      invoiceId: typeof body.invoiceId === "string" ? body.invoiceId : undefined,
      balanceExpectedDate,
      userId: user.id,
    });

    const populated = await PrimaryOrder.findById(id)
      .populate("vendor", "vendorName contactPerson phone")
      .populate("project", "projectId name")
      .lean();

    return successResponse({ order: populated, receipt: result.receipt, fullyReceived: result.fullyReceived }, 201);
  } catch (err) {
    if (err instanceof DeliveryError) return errorResponse(err.message, err.code, err.status);
    console.error("Failed to record primary order delivery", id, err);
    return errorResponse("Could not record the delivery", "DELIVERY_ERROR", 500);
  }
}
