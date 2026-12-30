import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { Material } from "@/server/models/material";
import { ProjectSiteLog, type IPriceBand } from "@/server/models/project-site-log";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { recordMaterialChange } from "@/server/services/project-changes";
import { presentFor } from "@/server/services/project-access";
import { bandOf, bandsRow, splitPriceBands } from "@/server/services/price-bands";
import * as X from "@/lib/exact-money";

/**
 * Mark material as consumed at site: one "consumed" site-log row, costed FIFO
 * from the delivered dispatch batches of the same billing nature (the same
 * oldest-first order the economics use). Quantity can never exceed what is
 * still at site (delivered − already consumed − returned).
 *
 * A Project Manager may do this only for a project assigned to him; anyone
 * else needs inventory.issue. No money goes back to a Project Manager
 * (presentFor strips the rates from the response, as everywhere else).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  const isPM = user.role === "PROJECT_MANAGER";
  if (isPM) {
    if (!(user.assignedProjects || []).some((p) => String(p) === id)) {
      return errorResponse("Not found", "NOT_FOUND", 404);
    }
  } else if (!user.permissions.includes("inventory.issue")) {
    return errorResponse("Forbidden", "FORBIDDEN", 403);
  }
  if (!mongoose.isValidObjectId(id) || !(await Project.exists({ _id: id, isDeleted: { $ne: true } }))) {
    return errorResponse("Not found", "NOT_FOUND", 404);
  }

  const body = await req.json().catch(() => null);
  if (!body || !mongoose.isValidObjectId(body.material)) {
    return errorResponse("Choose a material", "VALIDATION_ERROR", 400);
  }
  const billingType = body.billingType === "non-billable" ? "non-billable" : "billable";
  const quantity = Number(body.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return errorResponse("Quantity must be above zero", "VALIDATION_ERROR", 400);
  }
  const want = X.exact(quantity);
  const when = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(when.getTime())) return errorResponse("Invalid date", "VALIDATION_ERROR", 400);
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) || undefined : undefined;

  const material = await Material.findOne({ _id: body.material, isActive: { $ne: false } })
    .select("productId name size unit")
    .lean();
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  const allMovements = await ProjectSiteLog.find({ project: id, material: material._id })
    .sort({ deliveredAt: 1, date: 1, createdAt: 1, _id: 1 })
    .lean();
  // Legacy rows may carry no billingType; economics reads those as billable
  // unless flagged complimentary — classify the same way here.
  const effectiveBilling = (m: (typeof allMovements)[number]) =>
    m.billingType ? m.billingType : m.complimentary ? "non-billable" : "billable";
  const movements = allMovements.filter((m) => effectiveBilling(m) === billingType);

  const delivered = movements.filter((m) => m.type === "dispatch" && m.deliveryStatus === "delivered");
  const orderedBands: IPriceBand[] = delivered.flatMap((row) =>
    row.priceBands?.length
      ? row.priceBands
      : [bandOf(X.exact(row.quantity), X.exact(row.rateExact ?? row.rate))]
  );
  const settled = movements
    .filter((m) => m.type === "consumed" || m.type === "returned")
    .reduce((s, m) => X.add(s, X.exact(m.quantity)), X.exact(0));

  const { taken, left } = splitPriceBands(orderedBands, X.toNumber(settled), "0");
  void taken;
  const balance = left.reduce((s, b) => X.add(s, X.exact(b.quantity)), X.exact(0));
  if (X.cmp(want, balance) > 0) {
    return errorResponse(
      `Only ${X.toNumber(balance)} ${material.unit} of ${material.name} is at site to consume`,
      "VALIDATION_ERROR",
      400
    );
  }

  const fallback = delivered.length
    ? String(delivered[delivered.length - 1].rateExact ?? delivered[delivered.length - 1].rate)
    : "0";
  const consumedBands = splitPriceBands(left, quantity, fallback).taken;

  try {
    const entry = await ProjectSiteLog.create({
      project: id,
      material: material._id,
      productId: material.productId,
      type: "consumed",
      ...bandsRow(consumedBands),
      priceBands: consumedBands,
      date: when,
      deliveryStatus: "delivered",
      billingType,
      complimentary: billingType === "non-billable",
      source: "inventory",
      ...(note ? { note } : {}),
      createdBy: user.id,
    });

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "project_site_logs",
      recordId: entry._id.toString(),
      newValue: { project: id, material: material.productId, quantity, billingType, consumed: true },
    });
    await recordMaterialChange({ project: id, kind: "consumed", item: material._id, quantity, userId: user.id });

    return successResponse(presentFor(user, entry), 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not mark the material consumed.";
    return errorResponse(message, "CREATE_ERROR", 400);
  }
}
