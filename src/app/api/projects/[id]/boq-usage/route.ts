import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { askedByItem, boqUsage } from "@/server/services/boq-overrun";

/**
 * Expected (BOQ) quantity and how much has already been asked for, per item code,
 * so the requirement dialog can warn before a request goes over the BOQ. Items asked for
 * without being on the BOQ come back with planned 0.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("project.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === id))
    return errorResponse("Project not found", "NOT_FOUND", 404);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Project not found", "NOT_FOUND", 404);

  const usage = await boqUsage([id]);
  const asked = await askedByItem([new mongoose.Types.ObjectId(id)]);
  return successResponse(
    Object.fromEntries([
      ...[...asked].map(([key, quantity]) => [key.slice(id.length + 1), { planned: 0, asked: quantity }]),
      ...[...usage.values()].map((u) => [u.sku, { planned: u.planned, asked: u.asked }]),
    ])
  );
}
