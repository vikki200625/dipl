import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getActiveChallans } from "@/server/services/active-challans";

/** Challans whose goods are still in transit, each with its material lines. */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  // The CEO dashboard shows this too, so dashboard access is enough to read it.
  if (!user.permissions.includes("inventory.view") && !user.permissions.includes("dashboard.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  return successResponse(await getActiveChallans());
}
