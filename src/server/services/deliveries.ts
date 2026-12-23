import mongoose from "mongoose";
import { after } from "next/server";
import { PrimaryOrder, type IPrimaryOrderLine } from "@/server/models/primary-order";
import { DeliveryReceipt } from "@/server/models/delivery-receipt";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { InventoryLog } from "@/server/models/inventory-log";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { receiveLot } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import { settlePendingWithVendorDelivery } from "@/server/services/shortages";
import * as X from "@/lib/exact-money";
import { notifyInTransit } from "@/server/services/whatsapp";
import { createAuditLog } from "@/lib/audit";

export class DeliveryError extends Error {
  constructor(
    message: string,
    readonly code = "DELIVERY_ERROR",
    readonly status = 400
  ) {
    super(message);
  }
}

export interface ReceiveLineInput {
  lineId: string;
  quantity: number;
}

export interface ReceiveDeliveryInput {
  orderId: string;
  /** What actually arrived. Omit to receive everything still outstanding (legacy "delivered" action). */
  lines?: ReceiveLineInput[];
  challanNumber?: string;
  receivedBy?: string;
  receivedAt?: Date;
  invoiceId?: string;
  /** Required when this delivery leaves anything outstanding: when the pending items are expected. */
  balanceExpectedDate?: Date;
  userId: string;
}

interface ReceiptLine {
  lineId: string;
  material: mongoose.Types.ObjectId;
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  rate: number;
  billingType: "billable" | "non-billable";
}

const EPS = 1e-6;
const remainingOf = (l: Pick<IPrimaryOrderLine, "quantity" | "receivedQty">) =>
  Math.max(0, (l.quantity ?? 0) - (l.receivedQty ?? 0));

/**
 * Record a delivery against a purchase order — all of it, or only the lines and
 * quantities that actually arrived.
 *
 * The order is claimed for the duration so two clicks cannot post the same lot
 * twice. Only the received quantity moves into stock (or onto the project site);
 * the rest stays as balance on the PO until the next receipt.
 */
export async function receiveDelivery(input: ReceiveDeliveryInput) {
  if (!mongoose.isValidObjectId(input.orderId)) throw new DeliveryError("Order not found", "NOT_FOUND", 404);

  const now = new Date();
  const staleBefore = new Date(now.getTime() - 2 * 60 * 1000);

  const order = await PrimaryOrder.findOneAndUpdate(
    {
      _id: input.orderId,
      isDeleted: { $ne: true },
      status: { $in: ["placed", "partial"] },
      $or: [{ deliveryInFlight: { $ne: true } }, { deliveryInFlightAt: { $lt: staleBefore } }],
    },
    { $set: { deliveryInFlight: true, deliveryInFlightAt: now } },
    { new: false }
  );
  if (!order) {
    const exists = await PrimaryOrder.findOne({ _id: input.orderId, isDeleted: { $ne: true } })
      .select("status deliveryInFlight")
      .lean<{ status: string; deliveryInFlight?: boolean }>();
    if (!exists) throw new DeliveryError("Order not found", "NOT_FOUND", 404);
    if (exists.status === "delivered") throw new DeliveryError("This order has already been fully received", "ALREADY_DELIVERED", 409);
    if (exists.status === "draft") throw new DeliveryError("A draft order cannot be received", "DRAFT_ORDER", 409);
    if (exists.deliveryInFlight) throw new DeliveryError("This delivery is already being recorded, please wait a moment", "IN_PROGRESS", 409);
    throw new DeliveryError("This order cannot be received right now", "INVALID_STATE", 409);
  }

  let receiptId: mongoose.Types.ObjectId | null = null;
  try {
    // Build the receipt lines: explicit quantities, or everything still outstanding.
    const requested = new Map<string, number>();
    if (input.lines && input.lines.length > 0) {
      for (const l of input.lines) {
        if (l?.lineId) requested.set(l.lineId, (requested.get(l.lineId) ?? 0) + Number(l.quantity ?? 0));
      }
    } else {
      for (const l of order.lines) requested.set(l.lineId, remainingOf(l));
    }

    const receiptLines: ReceiptLine[] = [];
    for (const [lineId, rawQty] of requested) {
      const line = (order.lines as IPrimaryOrderLine[]).find((l: IPrimaryOrderLine) => l.lineId === lineId);
      if (!line) throw new DeliveryError("One of the items is not on this order", "VALIDATION_ERROR", 400);
      const qty = Number(rawQty);
      if (!Number.isFinite(qty)) throw new DeliveryError("Enter a valid quantity", "VALIDATION_ERROR", 400);
      if (qty <= EPS) continue;
      const remaining = remainingOf(line);
      if (qty > remaining + EPS)
        throw new DeliveryError(
          `Only ${remaining} ${line.unit} of ${line.name} is still outstanding`,
          "OVER_DELIVERY",
          400
        );
      receiptLines.push({
        lineId,
        material: line.material as unknown as mongoose.Types.ObjectId,
        productId: line.productId,
        name: line.name,
        unit: line.unit,
        quantity: qty,
        rate: line.rate,
        // Older orders have no line-level flag; fall back to the whole-PO setting.
        billingType:
          line.billingType === "non-billable" || line.billingType === "billable"
            ? line.billingType
            : order.billingType === "non-billable"
              ? "non-billable"
              : "billable",
      });
    }
    if (receiptLines.length === 0)
      throw new DeliveryError("Enter how much of the order actually arrived", "VALIDATION_ERROR", 400);

    // Will anything still be outstanding after this delivery? If so, the pending items need a new date.
    const arrivingNow = new Map(receiptLines.map((l) => [l.lineId, l.quantity]));
    const leavesBalance = (order.lines as IPrimaryOrderLine[]).some(
      (l: IPrimaryOrderLine) => (l.receivedQty ?? 0) + (arrivingNow.get(l.lineId) ?? 0) < l.quantity - EPS
    );
    if (leavesBalance) {
      const d = input.balanceExpectedDate;
      if (!d || Number.isNaN(d.getTime()))
        throw new DeliveryError("This is a partial delivery — enter when the pending items are expected", "VALIDATION_ERROR", 400);
    }

    // Link the invoice(s) for this lot: an explicit one, or — since the
    // "confirm delivery" screen never asks which invoice a lot is for — every
    // invoice on this order not yet tied to an earlier delivery. Usually
    // that's one, but it can be several when more than one was captured
    // before this delivery was ever recorded, and every one of their challan
    // numbers still belongs on the GRN.
    let invoices: { _id: mongoose.Types.ObjectId; challanNumber?: string }[] = [];
    if (input.invoiceId && mongoose.isValidObjectId(input.invoiceId)) {
      const invoice = await VendorInvoice.findOne({ _id: input.invoiceId, primaryOrder: order._id })
        .select("_id challanNumber")
        .lean<{ _id: mongoose.Types.ObjectId; challanNumber?: string }>();
      if (!invoice) throw new DeliveryError("That invoice does not belong to this order", "VALIDATION_ERROR", 400);
      invoices = [invoice];
    } else {
      invoices = await VendorInvoice.find({ primaryOrder: order._id, deliveryReceipt: null })
        .select("_id challanNumber")
        .sort({ date: -1 })
        .lean<{ _id: mongoose.Types.ObjectId; challanNumber?: string }[]>();
    }

    const invoiceChallans = [...new Set(invoices.map((i) => i.challanNumber).filter((c): c is string => !!c))];

    const receipt = await DeliveryReceipt.create({
      primaryOrder: order._id,
      invoices: invoices.map((i) => i._id),
      challanNumber: (input.challanNumber ?? "").trim() || invoiceChallans.join(" / ") || undefined,
      receivedBy: (input.receivedBy ?? "").trim() || undefined,
      receivedAt: input.receivedAt && !Number.isNaN(input.receivedAt.getTime()) ? input.receivedAt : now,
      lines: receiptLines,
      createdBy: mongoose.isValidObjectId(input.userId) ? new mongoose.Types.ObjectId(input.userId) : undefined,
    });
    receiptId = receipt._id;
    if (invoices.length)
      await VendorInvoice.updateMany({ _id: { $in: invoices.map((i) => i._id) } }, { $set: { deliveryReceipt: receipt._id } });

    // Only the received quantity moves. Inventory raises stock; a project order
    // ships that lot and waits for site confirmation, exactly as before.
    if (order.destination === "inventory") {
      for (const line of receiptLines) {
        const existing = await InventoryLog.findOne({ material: line.material });
        // The item's price is the latest receipt's exact rate — never a blend of everything held.
        // What each batch cost lives on its own lot (created below).
        const rateText = X.toText(X.assertStorable(X.exact(line.rate)));
        if (existing) {
          await InventoryLog.updateOne(
            { _id: existing._id },
            {
              $inc: { quantity: line.quantity, quantityToDispatch: line.quantity },
              $set: { purchasePrice: line.rate, purchasePriceExact: rateText, addedAt: now },
            }
          );
        } else {
          await InventoryLog.create({
            material: line.material,
            productId: line.productId,
            sheet: order.destination,
            quantity: line.quantity,
            quantityToDispatch: line.quantity,
            purchasePrice: line.rate,
            purchasePriceExact: rateText,
            totalValue: 0,
            addedAt: now,
          });
        }
        await receiveLot({
          material: line.material,
          productId: line.productId,
          quantity: line.quantity,
          rate: line.rate,
          referenceNo: order.orderNo,
          vendor: order.vendor,
          receivedAt: now,
        });
        await refreshStockValue(line.material);
      }
    } else if (order.destination === "project" && order.project) {
      const logs = receiptLines.map((line) => ({
        project: order.project,
        material: line.material,
        productId: line.productId,
        type: "dispatch" as const,
        quantity: line.quantity,
        rate: line.rate,
        rateExact: X.toText(X.exact(line.rate)),
        value: Number(X.mulTexts(line.quantity, line.rate)),
        valueExact: X.mulTexts(line.quantity, line.rate),
        priceBands: [
          {
            rate: line.rate,
            rateExact: X.toText(X.exact(line.rate)),
            quantity: line.quantity,
            value: Number(X.mulTexts(line.quantity, line.rate)),
            valueExact: X.mulTexts(line.quantity, line.rate),
            referenceNo: order.orderNo,
          },
        ],
        billingType: line.billingType,
        complimentary: line.billingType === "non-billable",
        source: "vendor" as const,
        vendor: order.vendor,
        referenceNo: order.orderNo,
        date: now,
        deliveryStatus: "in_transit" as const,
        deliveryReceipt: receipt._id,
        note: `From order ${order.orderNo}`,
        createdBy: input.userId,
      }));
      const created = await ProjectSiteLog.insertMany(logs);
      after(() => notifyInTransit(created.map((c) => c._id)));
      // The delivery itself is already recorded; a failure here must not undo it.
      for (const line of receiptLines) {
        try {
          await settlePendingWithVendorDelivery(order.project, line.material, line.quantity);
        } catch (err) {
          console.error("Could not settle pending requests for", order.orderNo, line.productId, err);
        }
      }
    }

    // Apply the received quantities, then derive the PO's status from the lines.
    for (const line of receiptLines) {
      await PrimaryOrder.updateOne(
        { _id: order._id },
        { $inc: { "lines.$[l].receivedQty": line.quantity } },
        { arrayFilters: [{ "l.lineId": line.lineId }] }
      );
    }
    const fresh = await PrimaryOrder.findById(order._id).select("lines").lean<{ lines: IPrimaryOrderLine[] }>();
    const fullyReceived = !!fresh && fresh.lines.every((l) => (l.receivedQty ?? 0) >= l.quantity - EPS);
    await PrimaryOrder.updateOne(
      { _id: order._id },
      {
        $set: {
          status: fullyReceived ? "delivered" : "partial",
          deliveryInFlight: false,
          ...(!fullyReceived && input.balanceExpectedDate ? { balanceExpectedDate: input.balanceExpectedDate } : {}),
          ...(fullyReceived
            ? {
                deliveredAt: order.deliveredAt ?? now,
                ...(mongoose.isValidObjectId(input.userId)
                  ? { deliveredBy: new mongoose.Types.ObjectId(input.userId) }
                  : {}),
              }
            : {}),
        },
        $unset: { deliveryInFlightAt: 1, ...(fullyReceived ? { balanceExpectedDate: 1 } : {}) },
      }
    );

    await createAuditLog({
      userId: input.userId,
      action: "update",
      module: "primary_orders",
      recordId: order._id.toString(),
      newValue: {
        delivery: receipt._id.toString(),
        lines: receiptLines.map((l) => ({ lineId: l.lineId, quantity: l.quantity })),
        status: fullyReceived ? "delivered" : "partial",
        challanNumber: receipt.challanNumber,
        invoices: invoices.map((i) => i._id.toString()),
      },
    });

    return { receipt, fullyReceived };
  } catch (err) {
    // Stock/dispatch writes only start after the receipt exists; on failure remove
    // the half-made receipt so a retry is clean, and release the claim.
    if (receiptId) await DeliveryReceipt.deleteOne({ _id: receiptId }).catch(() => {});
    await PrimaryOrder.updateOne(
      { _id: order._id },
      { $set: { deliveryInFlight: false }, $unset: { deliveryInFlightAt: 1 } }
    ).catch(() => {});
    if (err instanceof DeliveryError) throw err;
    console.error("Failed to record delivery for primary order", input.orderId, err);
    throw new DeliveryError("Could not record the delivery", "DELIVERY_ERROR", 500);
  }
}
