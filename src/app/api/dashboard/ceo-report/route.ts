import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { getCeoReportData } from "@/server/services/ceo-report";

export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("dashboard.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const data = await getCeoReportData();
  return successResponse(data);
}
