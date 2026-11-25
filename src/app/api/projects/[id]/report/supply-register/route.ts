import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse } from "@/lib/api-utils";
import { buildSupplyRegisterExcel, buildSupplyRegisterPdf, getSupplyRegister } from "@/server/services/supply-register";

/**
 * The complete billable + non-billable supply record for a project.
 * ?format=pdf returns a PDF; the default is Excel.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  // Project Managers may only export the projects assigned to them.
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === id))
    return errorResponse("Not found", "NOT_FOUND", 404);

  const register = await getSupplyRegister(id);
  if (!register) return errorResponse("Not found", "NOT_FOUND", 404);

  const asPdf = req.nextUrl.searchParams.get("format") === "pdf";
  const file = asPdf ? await buildSupplyRegisterPdf(register) : await buildSupplyRegisterExcel(register);
  const contentType = asPdf
    ? "application/pdf"
    : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  return new Response(new Uint8Array(file.buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${file.fileName}"`,
      "Content-Length": String(file.buffer.length),
      "Cache-Control": "no-store",
    },
  });
}
