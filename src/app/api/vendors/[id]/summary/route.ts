import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Vendor } from "@/server/models/vendor";
import { PrimaryOrder } from "@/server/models/primary-order";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

interface OrderRow {
  _id: unknown;
  orderNo: string;
  status: "draft" | "placed" | "partial" | "delivered";
  totalAmount: number;
  freight?: number;
  gstPercent?: number;
  expectedDate: Date;
  deliveredAt?: Date;
  destination: string;
  createdAt: Date;
  lines: unknown[];
  project?: { projectId?: string; name?: string } | null;
}

/** Order value including freight and GST — the figure on the printed PO. */
function orderValue(o: { totalAmount: number; freight?: number; gstPercent?: number }) {
  return (o.totalAmount + (o.freight ?? 0)) * (1 + (o.gstPercent ?? 0) / 100);
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("vendor.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const vendor = await Vendor.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
  if (!vendor) return errorResponse("Not found", "NOT_FOUND", 404);

  const canSeeOrders = user.permissions.includes("purchase_order.view");
  const canSeeInvoices = user.permissions.includes("goods_receipt.view");

  const [orders, invoices] = await Promise.all([
    canSeeOrders
      ? PrimaryOrder.find({ vendor: id })
          .populate("project", "projectId name")
          .sort({ createdAt: -1 })
          .lean<OrderRow[]>()
      : Promise.resolve([] as OrderRow[]),
    canSeeInvoices
      ? VendorInvoice.find({ vendor: id }).select("status total").lean<{ status: string; total: number }[]>()
      : Promise.resolve([] as { status: string; total: number }[]),
  ]);

  const rows = orders.map((o) => ({
    _id: String(o._id),
    orderNo: o.orderNo,
    status: o.status,
    value: orderValue(o),
    lineCount: o.lines.length,
    destination: o.destination,
    project: o.project ? `${o.project.projectId ?? ""} ${o.project.name ?? ""}`.trim() : null,
    expectedDate: o.expectedDate,
    deliveredAt: o.deliveredAt ?? null,
    createdAt: o.createdAt,
  }));

  const delivered = rows.filter((r) => r.status === "delivered");
  const pending = rows.filter((r) => r.status !== "delivered");
  const now = Date.now();
  const sum = (list: { value: number }[]) => list.reduce((s, r) => s + r.value, 0);

  const posted = invoices.filter((i) => i.status === "posted");

  return successResponse({
    vendor,
    canSeeOrders,
    stats: {
      ordersIssued: rows.length,
      delivered: delivered.length,
      pending: pending.length,
      overdue: pending.filter((r) => new Date(r.expectedDate).getTime() < now).length,
      totalValue: sum(rows),
      deliveredValue: sum(delivered),
      pendingValue: sum(pending),
      invoicesPosted: posted.length,
      invoicesDraft: invoices.length - posted.length,
      invoicedValue: posted.reduce((s, i) => s + i.total, 0),
    },
    orders: rows,
  });
}
