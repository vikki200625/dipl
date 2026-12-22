import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { sumTexts } from "@/lib/exact-money";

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

  const [today] = await ProjectSiteLog.aggregate<{ lines: number; values: (string | number)[]; projects: unknown[] }>([
    // A requirement that has only been raised has not left the warehouse — don't
    // count it as dispatched. Free-issue lines carry a zero value by design.
    { $match: { type: "dispatch", date: { $gte: todayStart, $lte: todayEnd }, deliveryStatus: { $in: ["in_transit", "delivered"] } } },
    { $group: { _id: null, lines: { $sum: 1 }, values: { $push: { $ifNull: ["$valueExact", "$value"] } }, projects: { $addToSet: "$project" } } },
  ]);

  return successResponse({
    // Summed exactly from each row's stored value text — nothing is rounded or float-added.
    today: { lines: today?.lines ?? 0, value: Number(sumTexts(today?.values ?? [])), valueExact: sumTexts(today?.values ?? []), projects: today?.projects.length ?? 0 },
  });
}
