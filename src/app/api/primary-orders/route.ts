import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { PrimaryOrder, PRIMARY_ORDER_DESTINATIONS } from "@/server/models/primary-order";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Material } from "@/server/models/material";
import {
  getAuthenticatedUser,
  errorResponse,
  successResponse,
  paginatedResponse,
  parsePaginationParams,
  prefixRegex,
} from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { r2 } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { nextOrderNo } from "@/server/services/order-no";
import { billStatusFor } from "@/server/services/bill-status";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, skip } = parsePaginationParams(params);

  const filter: Record<string, unknown> = { isDeleted: { $ne: true } };
  if (params.get("destination")) filter.destination = params.get("destination");
  // "issued" is the PO list's default: anything actually sent to a vendor, never drafts.
  // "open" is what still has an outstanding balance (placed or partially received).
  const status = params.get("status");
  if (status === "issued") filter.status = { $in: ["placed", "partial", "delivered"] };
  else if (status === "open") filter.status = { $in: ["placed", "partial"] };
  else if (status) filter.status = status;
  if (params.get("project") && mongoose.isValidObjectId(params.get("project"))) filter.project = params.get("project");

  const search = params.get("search")?.trim();
  if (search) filter.orderNo = prefixRegex(search);

  const sortParam = params.get("sort");
  const sortBy: Record<string, 1 | -1> =
    sortParam === "expectedDate"
      ? { expectedDate: 1 }
      : sortParam === "orderDate"
        ? { orderDate: -1, createdAt: -1 }
        : { createdAt: -1 };

  const [rows, total, arrivals] = await Promise.all([
    PrimaryOrder.find(filter)
      .populate("vendor", "vendorName contactPerson phone")
      .populate("project", "projectId name")
      .sort(sortBy)
      .skip(skip)
      .limit(limit)
      .lean(),
    PrimaryOrder.countDocuments(filter),
    // The day the goods actually reached site, confirmed on the project page.
    ProjectSiteLog.aggregate<{ _id: string; arrivedAt: Date }>([
      { $match: { type: "dispatch", deliveryStatus: "delivered", referenceNo: { $nin: [null, ""] } } },
      { $group: { _id: "$referenceNo", arrivedAt: { $min: "$deliveredAt" } } },
    ]),
  ]);

  const arrivalByOrder = new Map(arrivals.map((a) => [a._id, a.arrivedAt]));
  const billStatus = await billStatusFor(rows as { _id: unknown; lines?: { lineId?: string; receivedQty?: number }[] }[]);
  return paginatedResponse(
    rows.map((o: Record<string, unknown>) => ({
      ...o,
      siteArrivedAt: arrivalByOrder.get(String(o.orderNo)) ?? null,
      billPending: billStatus.get(String(o._id))?.pending ?? false,
    })),
    total,
    page,
    limit
  );
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();

  if (!mongoose.isValidObjectId(body.vendor)) return errorResponse("Choose a vendor", "VALIDATION_ERROR", 400);
  if (!body.expectedDate) return errorResponse("Expected delivery date is required", "VALIDATION_ERROR", 400);
  const expectedDate = new Date(body.expectedDate);
  if (Number.isNaN(expectedDate.getTime())) return errorResponse("Invalid expected delivery date", "VALIDATION_ERROR", 400);

  // PO date can be backdated; defaults to today and is separate from when it was recorded.
  const orderDate = body.orderDate ? new Date(body.orderDate) : new Date();
  if (Number.isNaN(orderDate.getTime())) return errorResponse("Invalid PO date", "VALIDATION_ERROR", 400);

  const destination = body.destination;
  if (!(PRIMARY_ORDER_DESTINATIONS as readonly string[]).includes(destination))
    return errorResponse("Choose a destination", "VALIDATION_ERROR", 400);
  if (destination === "project" && !mongoose.isValidObjectId(body.project))
    return errorResponse("Choose a project for direct-to-site delivery", "VALIDATION_ERROR", 400);
  if (body.billingType !== undefined && body.billingType !== "billable" && body.billingType !== "non-billable")
    return errorResponse("Invalid billing type", "VALIDATION_ERROR", 400);

  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  if (rawLines.length === 0) return errorResponse("Add at least one material", "VALIDATION_ERROR", 400);

  const materialIds = rawLines.map((l: { material?: string }) => l.material).filter(Boolean);
  if (materialIds.some((id: string) => !mongoose.isValidObjectId(id)))
    return errorResponse("One of the materials is invalid", "VALIDATION_ERROR", 400);
  if (rawLines.some((l: { pieces?: unknown }) => parsePieces(l.pieces) === null)) return errorResponse(PIECES_ERROR, "VALIDATION_ERROR", 400);

  const materials = await Material.find({ _id: { $in: materialIds } }).lean();
  const matMap = new Map(materials.map((m) => [String(m._id), m]));

  const lines = rawLines.map((l: { material: string; quantity: unknown; rate: unknown; billingType?: unknown; remark?: unknown; pieces?: unknown }) => {
    const mat = matMap.get(l.material);
    const quantity = Number(l.quantity);
    const rate = Number(l.rate);
    // A line inherits its material's billing nature unless the PO overrides it.
    const billingType =
      l.billingType === "non-billable" || l.billingType === "billable"
        ? l.billingType
        : mat?.billingType === "non-billable"
          ? "non-billable"
          : "billable";
    return {
      lineId: new mongoose.Types.ObjectId().toString(),
      material: l.material,
      productId: mat?.productId ?? "",
      name: mat?.name ?? "",
      make: mat?.make ?? "",
      size: mat?.size ?? "",
      unit: mat?.unit ?? "Nos",
      countedUnit: mat?.countedUnit || undefined,
      countedUnitSize: mat?.countedUnitSize || undefined,
      quantity,
      pieces: takesPieces(mat?.unit, mat?.name) ? (parsePieces(l.pieces) ?? undefined) : undefined,
      receivedQty: 0,
      rate: r2(rate),
      amount: r2(quantity * rate),
      billingType,
      remark: typeof l.remark === "string" ? l.remark.trim().slice(0, 200) || undefined : undefined,
    };
  });

  if (
    rawLines.some(
      (l: { billingType?: unknown }) =>
        l.billingType !== undefined && l.billingType !== "billable" && l.billingType !== "non-billable"
    )
  )
    return errorResponse("Invalid line billing type", "VALIDATION_ERROR", 400);

  // The order-level flag is only a summary of its lines: a mixed PO stays billable.
  const billingType = lines.every((l: { billingType: string }) => l.billingType === "non-billable")
    ? "non-billable"
    : "billable";

  if (
    lines.some(
      (l: { quantity: number; rate: number; productId: string }) =>
        !l.productId || !Number.isFinite(l.quantity) || !(l.quantity > 0) || !Number.isFinite(l.rate) || !(l.rate >= 0)
    )
  )
    return errorResponse("Every line needs a material, a finite quantity above zero and a finite rate", "VALIDATION_ERROR", 400);

  const totalAmount = r2(lines.reduce((s: number, l: { amount: number }) => s + l.amount, 0));

  // Allocate from a persistent atomic counter so deleted orders and concurrent
  // requests can never produce a duplicate number.
  const orderNo = await nextOrderNo();

  try {
    // Direct-to-project orders wait for the vendor-shipment confirmation in /deliver,
    // which creates the "in_transit" site logs. Same two-step flow as a warehouse dispatch.
    const isDirectToProject = destination === "project";

    const order = await PrimaryOrder.create({
      orderNo,
      vendor: body.vendor,
      lines,
      totalAmount,
      freight: r2(Math.max(0, Number.isFinite(Number(body.freight)) ? Number(body.freight) : 0)),
      gstPercent: Math.min(
        28,
        Math.max(0, body.gstPercent === "" || body.gstPercent == null || !Number.isFinite(Number(body.gstPercent)) ? 18 : Number(body.gstPercent))
      ),
      paymentTerms: typeof body.paymentTerms === "string" ? body.paymentTerms.trim() || undefined : undefined,
      orderDate,
      expectedDate,
      destination,
      contactPerson: typeof body.contactPerson === "string" ? body.contactPerson.trim() || undefined : undefined,
      contactNumber: typeof body.contactNumber === "string" ? body.contactNumber.trim() || undefined : undefined,
      project: isDirectToProject ? body.project : undefined,
      billingType,
      notes: body.notes,
      status: "placed",
      createdBy: user.id,
    });

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "primary_orders",
      recordId: order._id.toString(),
      newValue: { orderNo, lines: lines.length, totalAmount },
    });
    return successResponse(order, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("E11000")) return errorResponse("That order number already exists", "DUPLICATE", 409);
    return errorResponse("Could not create the order", "CREATE_ERROR", 400);
  }
}
