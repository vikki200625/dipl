import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { ProjectCost, COST_TYPES } from "@/server/models/project-cost";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { recordChange } from "@/server/services/project-changes";
import { presentFor } from "@/server/services/project-access";

/**
 * Edit or remove one booked cost. A Project Manager may only touch costs he
 * entered himself on a project assigned to him; other roles with
 * project.edit may correct any entry. Amounts stay out of the change note
 * (Project Managers read it) but belong in the audit log.
 */
async function loadCost(req: NextRequest, params: Promise<{ id: string; costId: string }>) {
  const { id, costId } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return { error: errorResponse("Unauthorized", "UNAUTHORIZED", 401) };
  if (!user.permissions.includes("project.edit")) return { error: errorResponse("Forbidden", "FORBIDDEN", 403) };
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === id)) {
    return { error: errorResponse("Not found", "NOT_FOUND", 404) };
  }
  if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(costId)) {
    return { error: errorResponse("Not found", "NOT_FOUND", 404) };
  }
  if (!(await Project.exists({ _id: id, isDeleted: { $ne: true } }))) {
    return { error: errorResponse("Not found", "NOT_FOUND", 404) };
  }
  const cost = await ProjectCost.findOne({ _id: costId, project: id });
  if (!cost) return { error: errorResponse("Cost entry not found", "NOT_FOUND", 404) };
  if (user.role === "PROJECT_MANAGER" && String(cost.createdBy ?? "") !== user.id) {
    return { error: errorResponse("You can only change costs you entered yourself", "FORBIDDEN", 403) };
  }
  return { user, cost, id };
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; costId: string }> }) {
  const loaded = await loadCost(req, params);
  if ("error" in loaded) return loaded.error;
  const { user, cost, id } = loaded;

  const body = await req.json().catch(() => null);
  const updates: Record<string, unknown> = {};
  if (body?.type !== undefined) {
    if (!COST_TYPES.includes(body.type)) return errorResponse("Invalid cost type", "VALIDATION_ERROR", 400);
    updates.type = body.type;
  }
  if (body?.description !== undefined) {
    const description = String(body.description ?? "").trim();
    if (!description) return errorResponse("Description is required", "VALIDATION_ERROR", 400);
    updates.description = description;
  }
  if (body?.amount !== undefined) {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) return errorResponse("Amount must be positive", "VALIDATION_ERROR", 400);
    updates.amount = amount;
  }
  if (body?.date !== undefined) {
    const date = new Date(body.date);
    if (Number.isNaN(date.getTime())) return errorResponse("Invalid date", "VALIDATION_ERROR", 400);
    updates.date = date;
  }
  if (Object.keys(updates).length === 0) return errorResponse("Nothing to update", "VALIDATION_ERROR", 400);

  try {
    Object.assign(cost, updates);
    await cost.save();
    await createAuditLog({
      userId: user.id,
      action: "update",
      module: "project_costs",
      recordId: cost._id.toString(),
      newValue: { project: id, type: cost.type, amount: cost.amount, description: cost.description },
    });
    await recordChange({
      project: id,
      kind: "cost",
      text: `${String(cost.type).charAt(0).toUpperCase()}${String(cost.type).slice(1)} cost updated: ${String(cost.description).slice(0, 120)}`,
      userId: user.id,
    });
    return successResponse(presentFor(user, cost));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not update the cost.";
    return errorResponse(message, "UPDATE_ERROR", 400);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string; costId: string }> }) {
  const loaded = await loadCost(req, params);
  if ("error" in loaded) return loaded.error;
  const { user, cost, id } = loaded;

  try {
    await cost.deleteOne();
    await createAuditLog({
      userId: user.id,
      action: "delete",
      module: "project_costs",
      recordId: cost._id.toString(),
      newValue: { project: id, type: cost.type, amount: cost.amount, description: cost.description },
    });
    await recordChange({
      project: id,
      kind: "cost",
      text: `${String(cost.type).charAt(0).toUpperCase()}${String(cost.type).slice(1)} cost removed: ${String(cost.description).slice(0, 120)}`,
      userId: user.id,
    });
    return successResponse({ deleted: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not remove the cost.";
    return errorResponse(message, "DELETE_ERROR", 400);
  }
}
