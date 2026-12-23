import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { markReceivedSeen, unseenReceived } from "@/server/services/received-material";
import { presentFor } from "@/server/services/project-access";

/** Projects with material received since this user last opened them. */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const scope = user.role === "PROJECT_MANAGER" ? (user.assignedProjects || []).map(String) : undefined;
  return successResponse(presentFor(user, await unseenReceived(user.id, scope)));
}

/** Body `{ project }`: the user has opened this project, so clear its notification for them. */
export async function PATCH(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => null);
  const project = body?.project;
  if (typeof project !== "string" || !/^[a-f\d]{24}$/i.test(project))
    return errorResponse("Project not found", "NOT_FOUND", 404);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).map(String).includes(project))
    return errorResponse("Project not found", "NOT_FOUND", 404);

  await markReceivedSeen(user.id, project.toLowerCase());
  return successResponse({ project });
}
