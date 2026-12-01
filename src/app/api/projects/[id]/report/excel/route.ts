import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse } from "@/lib/api-utils";
import { getProjectOverviewData } from "@/server/services/project-overview";
import { buildProjectReportExcel } from "@/server/services/project-report-excel";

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

  const data = await getProjectOverviewData(id, { fullHistory: true });
  if (!data) return errorResponse("Not found", "NOT_FOUND", 404);

  const xlsx = await buildProjectReportExcel(data);
  const fileName = `${data.project.projectId}-report.xlsx`.replace(/[^\w.-]+/g, "-");

  return new Response(new Uint8Array(xlsx), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": String(xlsx.length),
    },
  });
}
