import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getOverdueDeliveries } from "@/server/services/overdue-deliveries";

/** Orders past their expected delivery date that are still not marked delivered. */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  // The CEO dashboard shows this too, so dashboard access is enough to read it.
  if (!user.permissions.includes("purchase_order.view") && !user.permissions.includes("dashboard.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  return successResponse(await getOverdueDeliveries());
}
