import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { PrimaryOrder, PRIMARY_ORDER_DESTINATIONS } from "@/server/models/primary-order";
import { Material } from "@/server/models/material";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { DeliveryReceipt } from "@/server/models/delivery-receipt";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { r2 } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { canManageDeletes, softDelete } from "@/server/services/recycle";
import { Site } from "@/server/models/site";

/** One purchase order with everything the printable PO document needs. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const order = await PrimaryOrder.findOne({ _id: id, isDeleted: { $ne: true } })
    .populate("vendor", "vendorName contactPerson phone email address city state pincode gst paymentTerms")
    .populate("project", "projectId name location")
    .populate("createdBy", "name")
    .lean<Record<string, unknown> & {
      project?: { _id: unknown } | null;
      lines?: Array<{ material?: unknown; name?: string; size?: string; make?: string; countedUnit?: string; countedUnitSize?: number }>;
    }>();
  if (!order) return errorResponse("Order not found", "NOT_FOUND", 404);

  // Every invoice captured against this PO (not just the first), newest first.
  const invoiceSelect = "invoiceNo date challanNumber receivedBy receivedAt taxable gst total status notes createdAt deliveryReceipt lines";
  const [site, invoiceRows, receipts] = await Promise.all([
    order.project
      ? Site.findOne({ project: order.project._id, isDeleted: { $ne: true } })
          .select("name address city state pincode contactPerson contactNumber")
          .lean()
      : null,
    VendorInvoice.find({ primaryOrder: id }).select(invoiceSelect).sort({ date: -1, createdAt: -1 }).lean(),
    DeliveryReceipt.find({ primaryOrder: id })
      .select("_id receivedAt receivedBy challanNumber invoice lines")
      .sort({ receivedAt: 1, createdAt: 1 })
      .lean<{ lines?: { material?: unknown; name: string; size?: string; quantity: number; unit: string; countedUnit?: string; countedUnitSize?: number }[] }[]>(),
  ]);

  // Older orders stored no make; look it up from the catalogue so the PO can print "Name / Make".
  // Name, size and counted-unit info are always read live off the material (the stored
  // line copies are only fallbacks for deleted items), so an edit in Inventory is
  // reflected on every past PO, receipt, project-material view and GRN immediately.
  const materialIds = [
    ...(order.lines ?? []).map((l) => l.material),
    ...receipts.flatMap((r) => (r.lines ?? []).map((l) => l.material)),
  ].filter((m) => m != null && mongoose.isValidObjectId(String(m)));
  if (materialIds.length > 0) {
    const mats = await Material.find({ _id: { $in: materialIds } }).select("name size make countedUnit countedUnitSize").lean();
    const matMap = new Map(mats.map((m) => [String(m._id), m]));
    if (order.lines) {
      order.lines = order.lines.map((l) => {
        const m = matMap.get(String(l.material));
        return {
          ...l,
          name: m?.name || l.name,
          size: m?.size ?? l.size,
          make: (l.make && l.make.trim()) || m?.make || "",
          countedUnit: m?.countedUnit,
          countedUnitSize: m?.countedUnitSize,
        };
      });
    }
    for (const r of receipts) {
      r.lines = (r.lines ?? []).map((l) => {
        const m = matMap.get(String(l.material));
        return { ...l, name: m?.name || l.name, size: m?.size ?? l.size, countedUnit: m?.countedUnit, countedUnitSize: m?.countedUnitSize };
      });
    }
  }

  const poValue = (order.lines ?? []).reduce(
    (s, l) => s + Number((l as { amount?: number }).amount ?? 0),
    0
  );
  const billed = invoiceRows.reduce((s, i) => s + Number((i as { total?: number }).total ?? 0), 0);

  return successResponse({ ...order, site, invoices: invoiceRows, receipts, poValue, billed });
}

/** Edit a placed purchase order (not once it has been delivered and stock posted). */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const order = await PrimaryOrder.findOne({ _id: id, isDeleted: { $ne: true } });
  if (!order) return errorResponse("Order not found", "NOT_FOUND", 404);
  // Once even one lot has been received (status partial) or the order is complete,
  // the ordered lines are committed — changing quantities would corrupt the balance.
  if (order.status !== "placed" && order.status !== "draft") {
    return errorResponse(
      "This purchase order has already been received (fully or partly) and can no longer be edited.",
      "ORDER_LOCKED",
      409
    );
  }
  if (order.status !== "draft" && (await DeliveryReceipt.exists({ primaryOrder: order._id }))) {
    return errorResponse(
      "This purchase order has already been received (fully or partly) and can no longer be edited.",
      "ORDER_LOCKED",
      409
    );
  }

  const body = await req.json();

  if (!mongoose.isValidObjectId(body.vendor)) return errorResponse("Choose a vendor", "VALIDATION_ERROR", 400);
  if (!body.expectedDate) return errorResponse("Expected delivery date is required", "VALIDATION_ERROR", 400);
  const expectedDate = new Date(body.expectedDate);
  if (Number.isNaN(expectedDate.getTime())) return errorResponse("Invalid expected delivery date", "VALIDATION_ERROR", 400);

  const orderDate = body.orderDate ? new Date(body.orderDate) : order.orderDate ?? new Date();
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
  if (materialIds.some((mid: string) => !mongoose.isValidObjectId(mid)))
    return errorResponse("One of the materials is invalid", "VALIDATION_ERROR", 400);
  if (rawLines.some((l: { pieces?: unknown }) => parsePieces(l.pieces) === null)) return errorResponse(PIECES_ERROR, "VALIDATION_ERROR", 400);

  const materials = await Material.find({ _id: { $in: materialIds } }).lean();
  const matMap = new Map(materials.map((m) => [String(m._id), m]));

  // Keep stable line ids across an edit so nothing references a line by position.
  const usedLineIds = new Set<string>();
  const lines = rawLines.map((l: { material: string; quantity: unknown; rate: unknown; lineId?: string; billingType?: unknown; remark?: unknown; pieces?: unknown }) => {
    const mat = matMap.get(l.material);
    const quantity = Number(l.quantity);
    const rate = Number(l.rate);
    let lineId = typeof l.lineId === "string" && l.lineId ? l.lineId : "";
    if (!lineId) {
      const prior = order.lines.find(
        (ol: { material: unknown; lineId?: string }) => String(ol.material) === l.material && !usedLineIds.has(ol.lineId ?? "")
      );
      lineId = prior?.lineId ?? "";
    }
    if (!lineId) lineId = new mongoose.Types.ObjectId().toString();
    usedLineIds.add(lineId);
    const billingType =
      l.billingType === "non-billable" || l.billingType === "billable"
        ? l.billingType
        : mat?.billingType === "non-billable"
          ? "non-billable"
          : "billable";
    return {
      lineId,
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

  if (
    lines.some(
      (l: { quantity: number; rate: number; productId: string; billingType: string }) =>
        !l.productId || !Number.isFinite(l.quantity) || !(l.quantity > 0) || !Number.isFinite(l.rate) || !(l.rate >= 0)
    )
  )
    return errorResponse("Every line needs a material, a finite quantity above zero and a finite rate", "VALIDATION_ERROR", 400);

  const previous = order.toObject();
  const totalAmount = r2(lines.reduce((sum: number, l: { amount: number }) => sum + l.amount, 0));

  order.vendor = body.vendor;
  order.lines = lines;
  order.totalAmount = totalAmount;
  order.freight = r2(Math.max(0, Number.isFinite(Number(body.freight)) ? Number(body.freight) : 0));
  order.gstPercent = Math.min(
    28,
    Math.max(0, body.gstPercent === "" || body.gstPercent == null || !Number.isFinite(Number(body.gstPercent)) ? 18 : Number(body.gstPercent))
  );
  order.paymentTerms = typeof body.paymentTerms === "string" ? body.paymentTerms.trim() || undefined : undefined;
  order.orderDate = orderDate;
  order.expectedDate = expectedDate;
  order.destination = destination;
  order.contactPerson = typeof body.contactPerson === "string" ? body.contactPerson.trim() || undefined : undefined;
  order.contactNumber = typeof body.contactNumber === "string" ? body.contactNumber.trim() || undefined : undefined;
  order.project = destination === "project" ? body.project : undefined;
  // The order-level flag is only a summary of its lines: a mixed PO stays billable.
  order.billingType = lines.every((l: { billingType: string }) => l.billingType === "non-billable")
    ? "non-billable"
    : "billable";
  order.notes = typeof body.notes === "string" ? body.notes : undefined;

  await order.save();

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "primary_orders",
    recordId: id,
    previousValue: previous as unknown as Record<string, unknown>,
    newValue: { lines: lines.length, totalAmount, vendor: body.vendor },
  });

  return successResponse(order);
}

/** Move a purchase order to the 30-day recycle bin. Team and Admin only. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("purchase_order.delete") || !canManageDeletes(user))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json().catch(() => ({}));
  const approvedBy = typeof body.approvedBy === "string" ? body.approvedBy.trim() : "";
  if (!approvedBy) return errorResponse("Enter who is giving permission", "VALIDATION_ERROR", 400);

  const doc = await softDelete("purchase_order", id, user, approvedBy.slice(0, 200));
  if (!doc) return errorResponse("Purchase order not found", "NOT_FOUND", 404);
  return successResponse(doc);
}
