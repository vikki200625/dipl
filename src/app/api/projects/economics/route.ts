import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { computeEconomics } from "@/server/services/project-economics";
import { presentEconomics, presentFor, seesMoney } from "@/server/services/project-access";

export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const scope =
    user.role === "PROJECT_MANAGER" ? { _id: { $in: user.assignedProjects || [] } } : {};
  const { economics, materials } = await computeEconomics({ status: { $ne: "cancelled" }, ...scope });
  const sum = (k: "contractValue" | "earned" | "atSite" | "contribution" | "totalCost") =>
    economics.reduce((s, e) => s + e[k], 0);

  return successResponse(presentFor(user, {
    summary: {
      total: economics.length,
      active: economics.filter((e) => e.status === "active").length,
      onHold: economics.filter((e) => e.status === "on_hold" || e.status === "delayed").length,
      ...(seesMoney(user) && {
        atSite: sum("atSite"),
        totalCost: sum("totalCost"),
        contractValue: sum("contractValue"),
        earned: sum("earned"),
        contribution: sum("contribution"),
      }),
    },
    projects: economics.map((e) => presentEconomics(user, e)),
    materials: materials
      .filter((m) => m.allocated > 0)
      .sort((a, b) => b.balanceValue - a.balanceValue)
      .slice(0, 40),
  }));
}
