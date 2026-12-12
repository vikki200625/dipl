import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { PrimaryOrder } from "@/server/models/primary-order";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { receiveDelivery, DeliveryError } from "@/server/services/deliveries";

/**
 * Confirm the whole of a purchase order has arrived. This is the one-click
 * "everything came" action; partial lots go through POST /deliveries.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.receive")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({} as Record<string, unknown>));

  try {
    await receiveDelivery({
      orderId: id,
      challanNumber: typeof body.challanNumber === "string" ? body.challanNumber : undefined,
      receivedBy: typeof body.receivedBy === "string" ? body.receivedBy : undefined,
      userId: user.id,
    });
  } catch (err) {
    if (err instanceof DeliveryError) return errorResponse(err.message, err.code, err.status);
    console.error("Failed to confirm delivery for primary order", id, err);
    return errorResponse("Could not confirm delivery.", "DELIVERY_ERROR", 500);
  }

  const populated = await PrimaryOrder.findById(id)
    .populate("vendor", "vendorName contactPerson phone")
    .populate("project", "projectId name")
    .lean();

  return successResponse(populated);
}
