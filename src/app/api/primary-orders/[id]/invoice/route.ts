import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { PrimaryOrder } from "@/server/models/primary-order";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

/**
 * Capture the supplier invoice for a logistics order BEFORE it is marked delivered.
 * Records a VendorInvoice against this PrimaryOrder (does NOT move stock — delivery
 * does that) and flags the order `invoiceCaptured`.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Order not found", "NOT_FOUND", 404);

  const order = await PrimaryOrder.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
  if (!order) return errorResponse("Order not found", "NOT_FOUND", 404);

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const invoiceNo = String(body.invoiceNo ?? "").trim() || order.orderNo;
  const challanNumber = String(body.challanNumber ?? "").trim();
  const receivedBy = String(body.receivedBy ?? "").trim();
  const notes = String(body.notes ?? "").trim();
  const receivedAt = body.receivedAt ? new Date(String(body.receivedAt)) : new Date();
  if (Number.isNaN(receivedAt.getTime())) return errorResponse("Invalid date received", "VALIDATION_ERROR", 400);

  // PrimaryOrder.totalAmount is the subtotal; GST sits on top (rate in gstPercent).
  const taxable = order.totalAmount ?? 0;
  const gst = Math.round((taxable * (order.gstPercent ?? 0)) / 100 * 100) / 100;
  const total = Math.round((taxable + gst) * 100) / 100;

  let invoice;
  try {
    invoice = await VendorInvoice.create({
      invoiceNo,
      vendor: order.vendor,
      primaryOrder: order._id,
      date: new Date(),
      lines: [],
      taxable,
      gst,
      total,
      captureMethod: "manual",
      status: "posted",
      postedAt: new Date(),
      postedBy: user.id,
      poReceivedQtyApplied: true,
      challanNumber: challanNumber || undefined,
      receivedBy: receivedBy || undefined,
      receivedAt,
      notes: notes || `Invoice for purchase order ${order.orderNo}`,
      createdBy: user.id,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("E11000")) return errorResponse("This supplier's invoice number is already captured", "DUPLICATE", 409);
    return errorResponse("Could not save the invoice", "CREATE_ERROR", 400);
  }

  await PrimaryOrder.updateOne(
    { _id: id },
    { $set: { invoiceCaptured: true, invoiceId: invoice._id, invoiceNo } }
  );

  await createAuditLog({
    userId: user.id,
    action: "create",
    module: "invoices",
    recordId: invoice._id.toString(),
    newValue: { invoiceNo, primaryOrder: order.orderNo, challanNumber, receivedBy, receivedAt, total },
  });

  return successResponse(invoice, 201);
}
