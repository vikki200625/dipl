import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { PurchaseOrder } from "@/server/models/purchase-order";
import { PrimaryOrder } from "@/server/models/primary-order";
import { Product } from "@/server/models/product";
import { Material } from "@/server/models/material";
import { Challan } from "@/server/models/challan";
import { Vendor } from "@/server/models/vendor";
import {
  getAuthenticatedUser,
  errorResponse,
  successResponse,
  paginatedResponse,
  parsePaginationParams,
  searchCondition,
} from "@/lib/api-utils";
import { learnAliases } from "@/server/services/invoice-pdf";
import { createAuditLog } from "@/lib/audit";
import { invoiceTotals, postInvoice, PostingError } from "@/server/services/procurement";

/** Keep only the numeric shortage snapshot fields an uploaded bill carries. */
function sanitizeShortage(v: unknown) {
  if (!Array.isArray(v)) return undefined;
  const rows = v
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map((r) => {
      const sku = typeof r.sku === "string" ? r.sku : undefined;
      const status = ["not_sent", "partial", "full", "already_complete"].includes(String(r.status)) ? (r.status as string) : undefined;
      return {
        sku,
        // Never drop a PO line from the snapshot just because its name is blank.
        name: String(r.name || sku || "Item").slice(0, 300),
        ordered: Number(r.ordered) || 0,
        remainingBefore: Number(r.remainingBefore) || 0,
        invoicedQty: Number(r.invoicedQty) || 0,
        shortQty: Number(r.shortQty) || 0,
        excessQty: Number(r.excessQty) || 0,
        status,
      };
    });
  return rows.length ? rows : undefined;
}

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, skip } = parsePaginationParams(params);
  const filter: Record<string, unknown> = {};
  if (params.get("status") === "draft" || params.get("status") === "posted") filter.status = params.get("status");
  if (params.get("primaryOrder") && mongoose.isValidObjectId(params.get("primaryOrder"))) filter.primaryOrder = params.get("primaryOrder");

  // Search by vendor name, invoice number or challan number (contains, per token).
  const search = (params.get("search") ?? "").trim();
  if (search) {
    const textCond = searchCondition(["invoiceNo", "challanNumber"], search);
    const vendorCond = searchCondition(["vendorName"], search);
    const vendorIds = vendorCond
      ? (await Vendor.find(vendorCond).select("_id").lean()).map((v) => v._id)
      : [];
    const ors: Record<string, unknown>[] = [];
    if (textCond) ors.push(textCond);
    if (vendorIds.length) ors.push({ vendor: { $in: vendorIds } });
    if (ors.length) filter.$or = ors;
  }

  const [data, total] = await Promise.all([
    VendorInvoice.find(filter)
      .populate("vendor", "vendorName")
      .populate("purchaseOrder", "poNumber")
      .populate({ path: "primaryOrder", select: "orderNo destination project", populate: { path: "project", select: "name" } })
      .populate("warehouse", "name")
      // Logistics-linked lines populate from Material (productId, no sku), standalone lines from Product (sku).
      .populate("lines.product", "sku name unit productId size")
      .sort({ date: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    VendorInvoice.countDocuments(filter),
  ]);
  for (const inv of data as unknown as { lines?: { product?: { sku?: string; productId?: string } }[] }[]) {
    for (const l of inv.lines ?? []) {
      if (l.product && !l.product.sku && l.product.productId) l.product.sku = l.product.productId;
    }
  }
  return paginatedResponse(data, total, page, limit);
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();
  const invoiceNo = String(body.invoiceNo ?? "").trim();
  if (!invoiceNo) return errorResponse("Invoice number is required", "VALIDATION_ERROR", 400);
  if (!String(body.receivedBy ?? "").trim()) return errorResponse("Who received the order is required", "VALIDATION_ERROR", 400);
  if (!body.receivedAt || Number.isNaN(new Date(String(body.receivedAt)).getTime()))
    return errorResponse("What date got it is required", "VALIDATION_ERROR", 400);
  if (!mongoose.isValidObjectId(body.vendor)) return errorResponse("Choose a supplier", "VALIDATION_ERROR", 400);
  // "Against purchase order" may reference a PurchaseOrder OR a logistics PrimaryOrder.
  let purchaseOrderId: string | undefined;
  let primaryOrderId: string | undefined;
  if (body.purchaseOrder) {
    if (!mongoose.isValidObjectId(body.purchaseOrder)) return errorResponse("Invalid purchase order", "VALIDATION_ERROR", 400);
    const po = await PurchaseOrder.findById(body.purchaseOrder).select("vendor status").lean<{ vendor: unknown; status: string }>();
    if (po) {
      if (String(po.vendor) !== String(body.vendor))
        return errorResponse("That purchase order belongs to a different supplier", "VALIDATION_ERROR", 400);
      if (po.status === "cancelled") return errorResponse("That purchase order is cancelled", "VALIDATION_ERROR", 400);
      purchaseOrderId = body.purchaseOrder;
    } else {
      const primary = await PrimaryOrder.findById(body.purchaseOrder).select("vendor status").lean<{ vendor: unknown; status: string }>();
      if (!primary || String(primary.vendor) !== String(body.vendor))
        return errorResponse("That purchase order belongs to a different supplier", "VALIDATION_ERROR", 400);
      if (primary.status === "cancelled") return errorResponse("That purchase order is cancelled", "VALIDATION_ERROR", 400);
      primaryOrderId = body.purchaseOrder;
    }
  }

  // Challan number: the entered supplier challan wins; when none was entered on a
  // logistics invoice, automatically pick up the generated challan number for the
  // project's delivery day (receivedAt), so downstream GRN/receipt labels carry it.
  let challanNumber = typeof body.challanNumber === "string" ? body.challanNumber.trim() || undefined : undefined;
  if (!challanNumber && primaryOrderId) {
    const po = await PrimaryOrder.findById(primaryOrderId).select("project").lean<{ project?: unknown }>();
    if (po?.project) {
      const receivedDay = (body.receivedAt ? new Date(String(body.receivedAt)) : new Date()).toISOString().slice(0, 10);
      const gens = await Challan.find({ project: po.project, dispatchDate: receivedDay }).select("challanNo source").lean<{ challanNo: string; source?: string }[]>();
      challanNumber = (gens.find((g) => g.source === "vendor") ?? gens[0])?.challanNo || undefined;
    }
  }

  // Receiving warehouse is required for stock-posting; logistics-linked invoices are record-only.
  if (!mongoose.isValidObjectId(body.warehouse) && !primaryOrderId)
    return errorResponse("Choose the receiving warehouse", "VALIDATION_ERROR", 400);

  const mapped: Array<{
    product: string | undefined;
    itemModel: "Product" | "Material";
    billText: string | undefined;
    quantity: number;
    rate: number;
    gstPercent: number;
    primaryOrderLine: string | undefined;
  }> = (Array.isArray(body.lines) ? body.lines : []).map(
    (l: { product?: string; billText?: unknown; quantity?: unknown; rate?: unknown; gstPercent?: unknown; primaryOrderLine?: unknown }) => ({
      product: l.product,
      billText: typeof l.billText === "string" ? l.billText : undefined,
      // Logistics-linked invoices are keyed to the real Material catalogue; standalone ones to Product.
      itemModel: primaryOrderId ? "Material" : "Product",
      quantity: Number(l.quantity),
      rate: Number(l.rate),
      gstPercent: l.gstPercent === undefined || l.gstPercent === "" ? 18 : Number(l.gstPercent),
      // The PO line this invoice line bills, when the invoice came from a logistics order.
      primaryOrderLine: typeof l.primaryOrderLine === "string" && l.primaryOrderLine ? l.primaryOrderLine : undefined,
    })
  );
  // Zero quantity = none of this item arrived on this bill: drop the line so it
  // stays pending on the PO (remaining-to-bill is recomputed from stored lines).
  const lines = mapped.filter((l) => !(Number.isFinite(l.quantity) && l.quantity === 0));
  if (mapped.length > 0 && lines.length === 0)
    return errorResponse(
      "At least one item with quantity above zero is required — zero-quantity items stay pending on the PO",
      "VALIDATION_ERROR",
      400,
    );
  // For stock-posting invoices every line needs a valid SKU; logistics-linked invoices may omit lines.
  const badLine = (l: { product?: string; quantity: number; rate: number; gstPercent: number }) =>
    !mongoose.isValidObjectId(l.product) ||
    !Number.isFinite(l.quantity) ||
    !(l.quantity > 0) ||
    !Number.isFinite(l.rate) ||
    !(l.rate >= 0) ||
    !Number.isFinite(l.gstPercent) ||
    !(l.gstPercent >= 0 && l.gstPercent <= 28);
  if (lines.length === 0) {
    if (!primaryOrderId)
      return errorResponse("Every line needs a SKU, a finite quantity above zero, a finite rate and GST between 0 and 28%", "VALIDATION_ERROR", 400);
  } else if (lines.some(badLine)) {
    return errorResponse("Every line needs a SKU, a finite quantity above zero, a finite rate and GST between 0 and 28%", "VALIDATION_ERROR", 400);
  }

  if (lines.length) {
    // Logistics-linked invoices are keyed to the real Material catalogue; standalone ones to Product.
    const itemModel = primaryOrderId ? Material : Product;
    const itemCount = await itemModel.countDocuments({ _id: { $in: lines.map((l: { product?: string }) => l.product) } });
    if (itemCount !== new Set(lines.map((l: { product?: string }) => l.product)).size)
      return errorResponse("One or more items no longer exist", "VALIDATION_ERROR", 400);
  }

  // Tie each invoice line back to a PO line. An explicit primaryOrderLine wins;
  // otherwise match by material, skipping PO lines another invoice line claims.
  if (primaryOrderId && lines.length) {
    const po = await PrimaryOrder.findById(primaryOrderId).select("lines").lean<{ lines?: { lineId?: string; material?: unknown }[] }>();
    const poLines = po?.lines ?? [];
    const used = new Set<string>();
    for (const l of lines) {
      const claimed = l.primaryOrderLine;
      if (claimed && poLines.some((pl) => pl.lineId === claimed)) {
        used.add(claimed);
        continue;
      }
      const match = poLines.find((pl) => String(pl.material) === String(l.product) && pl.lineId && !used.has(pl.lineId));
      if (match?.lineId) {
        l.primaryOrderLine = match.lineId;
        used.add(match.lineId);
      } else {
        l.primaryOrderLine = undefined;
      }
    }
  } else if (lines.length) {
    for (const l of lines) l.primaryOrderLine = undefined;
  }

  const totals = invoiceTotals(lines);
  let invoice;
  try {
    invoice = await VendorInvoice.create({
      invoiceNo,
      vendor: body.vendor,
      purchaseOrder: purchaseOrderId,
      primaryOrder: primaryOrderId,
      warehouse: body.warehouse || undefined,
      challanNumber,
      receivedBy: typeof body.receivedBy === "string" ? body.receivedBy.trim() || undefined : undefined,
      receivedAt: body.receivedAt ? new Date(String(body.receivedAt)) : undefined,
      date: body.date ? new Date(body.date) : new Date(),
      lines,
      ...totals,
      captureMethod: body.captureMethod === "upload" ? "upload" : "manual",
      poShortage: sanitizeShortage(body.poShortage),
      // Logistics-linked invoices are complete records (no separate stock posting); standalone ones await confirmation.
      status: primaryOrderId ? "posted" : "draft",
      postedAt: primaryOrderId ? new Date() : undefined,
      postedBy: primaryOrderId ? user.id : undefined,
      poReceivedQtyApplied: Boolean(primaryOrderId),
      notes: body.notes,
      createdBy: user.id,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("E11000")) return errorResponse("This supplier's invoice number is already captured", "DUPLICATE", 409);
    return errorResponse("Could not save the invoice", "CREATE_ERROR", 400);
  }

  await createAuditLog({
    userId: user.id,
    action: "create",
    module: "invoices",
    recordId: invoice._id.toString(),
    newValue: { invoiceNo, total: totals.total },
  });

  // Remember how this supplier words each item, so the next bill fills itself in.
  await learnAliases(String(body.vendor), lines);

  // Flag the logistics order so delivery knows its invoice is captured.
  if (primaryOrderId) {
    await PrimaryOrder.updateOne(
      { _id: primaryOrderId },
      { $set: { invoiceCaptured: true, invoiceId: invoice._id, invoiceNo } }
    );
  }

  // Invoices captured against a logistics order are recorded only — stock is moved
  // when the order itself is marked delivered, so don't post it here too.
  if (body.post === true && !primaryOrderId) {
    if (!user.permissions.includes("inventory.receive"))
      return successResponse({ ...invoice.toObject(), note: "Saved as draft — you cannot post receipts" }, 201);
    try {
      return successResponse(await postInvoice(invoice._id.toString(), user.id), 201);
    } catch (err) {
      if (err instanceof PostingError) return errorResponse(err.message, "INVALID_STATE", 409);
      throw err;
    }
  }
  return successResponse(invoice, 201);
}
