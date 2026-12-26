import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { changedSinceList, markListSeen } from "@/server/services/project-changes";

/** How many projects changed since this user last looked at the projects list. */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const scope = user.role === "PROJECT_MANAGER" ? (user.assignedProjects || []).map(String) : undefined;
  return successResponse({ projects: await changedSinceList(user, scope) });
}

/** The user is looking at the projects list, so the menu number is done with. */
export async function PATCH() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  await markListSeen(user.id);
  return successResponse({ projects: 0 });
}
