import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { canManageDeletes, listDeleted } from "@/server/services/recycle";

/** Items inside their 30-day restore window. Team and Admin only. */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("recycle.view") || !canManageDeletes(user))
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  return successResponse(await listDeleted());
}
