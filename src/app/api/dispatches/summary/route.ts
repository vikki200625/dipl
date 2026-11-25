import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

/** Today's dispatch totals for the cards on the Dispatched page (same "today" as the CEO dashboard). */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const [today] = await ProjectSiteLog.aggregate<{ lines: number; value: number; projects: unknown[] }>([
    // A requirement that has only been raised has not left the warehouse — don't
    // count it as dispatched. Free-issue lines carry a zero value by design.
    { $match: { type: "dispatch", date: { $gte: todayStart, $lte: todayEnd }, deliveryStatus: { $in: ["in_transit", "delivered"] } } },
    { $group: { _id: null, lines: { $sum: 1 }, value: { $sum: "$value" }, projects: { $addToSet: "$project" } } },
  ]);

  return successResponse({
    today: { lines: today?.lines ?? 0, value: today?.value ?? 0, projects: today?.projects.length ?? 0 },
  });
}
