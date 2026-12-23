import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getActiveChallans } from "@/server/services/active-challans";
import { presentFor } from "@/server/services/project-access";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (
    !user.permissions.includes("inventory.view") &&
    !user.permissions.includes("dashboard.view") &&
    !user.permissions.includes("purchase_request.create")
  ) {
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  }

  const challan = (await getActiveChallans()).find((item) => item._id === id);
  const outOfScope =
    user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === challan?.project._id);
  if (!challan || outOfScope) return errorResponse("Challan not found", "NOT_FOUND", 404);
  return successResponse(presentFor(user, challan));
}
