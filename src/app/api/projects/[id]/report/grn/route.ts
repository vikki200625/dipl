import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse } from "@/lib/api-utils";
import { buildGrnExcel, getGrnSummary } from "@/server/services/project-grn-excel";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  // Project Managers may only export the projects assigned to them.
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === id))
    return errorResponse("Not found", "NOT_FOUND", 404);

  const summary = await getGrnSummary(id);
  if (!summary) return errorResponse("Not found", "NOT_FOUND", 404);
  const grn = await buildGrnExcel(summary);

  return new Response(new Uint8Array(grn.buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${grn.fileName}"`,
      "Content-Length": String(grn.buffer.length),
      "Cache-Control": "no-store",
    },
  });
}
