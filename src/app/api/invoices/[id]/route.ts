import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { VendorInvoice, type IInvoiceLine } from "@/server/models/vendor-invoice";
import { PurchaseOrder } from "@/server/models/purchase-order";
import { PrimaryOrder } from "@/server/models/primary-order";
import { Material } from "@/server/models/material";
import { DeliveryReceipt } from "@/server/models/delivery-receipt";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { learnAliases } from "@/server/services/invoice-match";
import { invoiceTotals, postInvoice, PostingError, resolveItemModels } from "@/server/services/procurement";

type RawLine = { product?: string; quantity?: unknown; rate?: unknown; gstPercent?: unknown; primaryOrderLine?: unknown; billText?: unknown };

const billTextOf = (l: RawLine) => (typeof l.billText === "string" && l.billText.trim() ? l.billText.trim().slice(0, 300) : undefined);

const badLine = (l: { product?: string; quantity: number; rate: number; gstPercent: number }) =>
  !mongoose.isValidObjectId(l.product) ||
  !Number.isFinite(l.quantity) ||
  !(l.quantity > 0) ||
  !Number.isFinite(l.rate) ||
  !(l.rate >= 0) ||
  !Number.isFinite(l.gstPercent) ||
  !(l.gstPercent >= 0 && l.gstPercent <= 28);

/** Edit a standalone (non-logistics) draft bill — vendor, warehouse, PO and all. */
async function editStandalone(invoice: InstanceType<typeof VendorInvoice>, body: Record<string, unknown>) {
  if (!mongoose.isValidObjectId(body.vendor)) return errorResponse("Choose a supplier", "VALIDATION_ERROR", 400);

  let purchaseOrderId: string | undefined;
  if (body.purchaseOrder) {
    if (!mongoose.isValidObjectId(body.purchaseOrder)) return errorResponse("Invalid purchase order", "VALIDATION_ERROR", 400);
    const po = await PurchaseOrder.findById(body.purchaseOrder).select("vendor status").lean<{ vendor: unknown; status: string }>();
    if (!po) return errorResponse("That purchase order no longer exists", "VALIDATION_ERROR", 400);
    if (String(po.vendor) !== String(body.vendor))
      return errorResponse("That purchase order belongs to a different supplier", "VALIDATION_ERROR", 400);
    if (po.status === "cancelled") return errorResponse("That purchase order is cancelled", "VALIDATION_ERROR", 400);
    purchaseOrderId = body.purchaseOrder as string;
  }
  const mapped = (Array.isArray(body.lines) ? body.lines : []).map((l: RawLine) => ({
    product: l.product,
    itemModel: "Material" as "Product" | "Material", // settled below, once the items are looked up
    billText: billTextOf(l),
    quantity: Number(l.quantity),
    rate: Number(l.rate),
    gstPercent: l.gstPercent === undefined || l.gstPercent === "" ? 18 : Number(l.gstPercent),
  }));
  // Zero quantity = not received on this bill: drop it; it stays pending.
  const lines = mapped.filter((l) => !(Number.isFinite(l.quantity) && l.quantity === 0));
  if (lines.length === 0 || lines.some(badLine))
    return errorResponse("Every line needs a SKU, a finite quantity above zero, a finite rate and GST between 0 and 28%", "VALIDATION_ERROR", 400);

  const models = await resolveItemModels(lines.map((l) => String(l.product)));
  if (!models) return errorResponse("One or more items no longer exist", "VALIDATION_ERROR", 400);
  for (const l of lines) l.itemModel = models.get(String(l.product))!;
  if ([...models.values()].includes("Product") && !mongoose.isValidObjectId(body.warehouse))
    return errorResponse("Choose the receiving warehouse", "VALIDATION_ERROR", 400);

  const totals = invoiceTotals(lines);
  invoice.vendor = body.vendor as unknown as mongoose.Types.ObjectId;
  invoice.purchaseOrder = purchaseOrderId as unknown as mongoose.Types.ObjectId | undefined;
  invoice.warehouse = (body.warehouse || undefined) as unknown as mongoose.Types.ObjectId;
  invoice.lines = lines as unknown as IInvoiceLine[];
  invoice.taxable = totals.taxable;
  invoice.gst = totals.gst;
  invoice.total = totals.total;
  return null;
}

/**
 * Edit a bill captured against a logistics order. Vendor/PO/warehouse aren't
 * editable here — they follow the order. Delivery reads its stock rate from
 * the PrimaryOrder's own lines, never from the invoice, so editing is safe
 * even after a receipt has been recorded — the receipt's own challan number
 * is kept in sync afterward (see `resyncReceiptChallan`) so the GRN doesn't
 * go stale.
 */
async function editLogisticsLinked(invoice: InstanceType<typeof VendorInvoice>, body: Record<string, unknown>) {
  const mapped = (Array.isArray(body.lines) ? body.lines : []).map((l: RawLine) => ({
    product: l.product,
    itemModel: "Material" as const,
    billText: billTextOf(l),
    quantity: Number(l.quantity),
    rate: Number(l.rate),
    gstPercent: l.gstPercent === undefined || l.gstPercent === "" ? 18 : Number(l.gstPercent),
    primaryOrderLine: typeof l.primaryOrderLine === "string" && l.primaryOrderLine ? l.primaryOrderLine : undefined,
  }));
  // Zero quantity = not received on this bill: drop it; it stays pending on the PO.
  const lines = mapped.filter((l) => !(Number.isFinite(l.quantity) && l.quantity === 0));
  if (lines.some(badLine))
    return errorResponse("Every line needs an item, a finite quantity above zero, a finite rate and GST between 0 and 28%", "VALIDATION_ERROR", 400);

  if (lines.length) {
    const itemCount = await Material.countDocuments({ _id: { $in: lines.map((l) => l.product) } });
    if (itemCount !== new Set(lines.map((l) => l.product)).size)
      return errorResponse("One or more items no longer exist", "VALIDATION_ERROR", 400);

    const po = await PrimaryOrder.findById(invoice.primaryOrder).select("lines").lean<{ lines?: { lineId?: string; material?: unknown }[] }>();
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
  }

  const totals = invoiceTotals(lines);
  invoice.lines = lines as unknown as IInvoiceLine[];
  invoice.taxable = totals.taxable;
  invoice.gst = totals.gst;
  invoice.total = totals.total;
  return null;
}

/** Recompute a linked delivery receipt's challan number from its invoices' current values. */
async function resyncReceiptChallan(receiptId: mongoose.Types.ObjectId) {
  const receipt = await DeliveryReceipt.findById(receiptId).select("invoices").lean<{ invoices?: unknown[] }>();
  if (!receipt?.invoices?.length) return;
  const invoices = await VendorInvoice.find({ _id: { $in: receipt.invoices } })
    .select("challanNumber")
    .lean<{ challanNumber?: string }[]>();
  const challans = [...new Set(invoices.map((i) => i.challanNumber).filter((c): c is string => !!c))];
  await DeliveryReceipt.updateOne({ _id: receiptId }, { $set: { challanNumber: challans.join(" / ") || undefined } });
}

/** One invoice with vendor/PO/warehouse and populated lines — the shape the review modal renders. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const inv = (await VendorInvoice.findById(id)
    .populate("vendor", "vendorName")
    .populate("purchaseOrder", "poNumber")
    .populate({ path: "primaryOrder", select: "orderNo destination project", populate: { path: "project", select: "name" } })
    .populate("warehouse", "name")
    .populate("lines.product", "sku name unit productId size")
    .lean()) as unknown as { lines?: Array<{ product?: { sku?: string; productId?: string } | null }> } & Record<string, unknown>;
  if (!inv) return errorResponse("Invoice not found", "NOT_FOUND", 404);
  for (const l of inv.lines ?? []) {
    if (l.product && !l.product.sku && l.product.productId) l.product.sku = l.product.productId;
  }
  return successResponse(inv);
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const invoice = await VendorInvoice.findById(id);
  if (!invoice) return errorResponse("Bill not found", "NOT_FOUND", 404);

  const isLogisticsLinked = Boolean(invoice.primaryOrder);
  // A standalone bill that actually posted has already moved stock and set product
  // cost at its old quantities/rates — editing it now would silently corrupt both.
  // A logistics-linked bill never does that here (delivery prices off the PO's own
  // lines), so it stays editable regardless of status or whether it's been received.
  if (!isLogisticsLinked && invoice.status !== "draft")
    return errorResponse("Only a bill awaiting confirmation can be edited — this one has already posted.", "INVALID_STATE", 409);

  const body = await req.json();
  const invoiceNo = String(body.invoiceNo ?? "").trim();
  if (!invoiceNo) return errorResponse("Invoice number is required", "VALIDATION_ERROR", 400);
  if (!String(body.receivedBy ?? "").trim()) return errorResponse("Who received the order is required", "VALIDATION_ERROR", 400);
  if (!body.receivedAt || Number.isNaN(new Date(String(body.receivedAt)).getTime()))
    return errorResponse("What date got it is required", "VALIDATION_ERROR", 400);

  const previous = invoice.toObject();
  const err = isLogisticsLinked ? await editLogisticsLinked(invoice, body) : await editStandalone(invoice, body);
  if (err) return err;

  invoice.invoiceNo = invoiceNo;
  invoice.challanNumber = typeof body.challanNumber === "string" ? body.challanNumber.trim() || undefined : undefined;
  invoice.receivedBy = typeof body.receivedBy === "string" ? body.receivedBy.trim() || undefined : undefined;
  invoice.receivedAt = new Date(String(body.receivedAt));
  invoice.date = body.date ? new Date(body.date) : invoice.date;
  invoice.notes = body.notes;

  try {
    await invoice.save();
  } catch (saveErr) {
    const msg = saveErr instanceof Error ? saveErr.message : "";
    if (msg.includes("E11000")) return errorResponse("This supplier's invoice number is already captured", "DUPLICATE", 409);
    return errorResponse("Could not save the bill", "UPDATE_ERROR", 400);
  }

  // A corrected item replaces what was remembered for this supplier's wording.
  await learnAliases(String(invoice.vendor), (invoice.lines as IInvoiceLine[]).map((l) => ({ product: String(l.product), itemModel: l.itemModel, billText: l.billText })));

  if (isLogisticsLinked && invoiceNo !== previous.invoiceNo)
    await PrimaryOrder.updateOne({ _id: invoice.primaryOrder }, { $set: { invoiceNo } });
  if (isLogisticsLinked && invoice.deliveryReceipt) await resyncReceiptChallan(invoice.deliveryReceipt);

  await createAuditLog({
    userId: user.id,
    action: "update",
    module: "invoices",
    recordId: id,
    previousValue: previous as unknown as Record<string, unknown>,
    newValue: { invoiceNo, total: invoice.total },
  });

  if (body.post === true && !isLogisticsLinked) {
    if (!user.permissions.includes("inventory.receive"))
      return successResponse({ ...invoice.toObject(), note: "Saved as draft — you cannot post receipts" });
    try {
      return successResponse(await postInvoice(invoice._id.toString(), user.id));
    } catch (postErr) {
      if (postErr instanceof PostingError) return errorResponse(postErr.message, "INVALID_STATE", 409);
      throw postErr;
    }
  }

  return successResponse(invoice);
}
