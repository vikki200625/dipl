import mongoose from "mongoose";
import { Product } from "@/server/models/product";
import { Material } from "@/server/models/material";
import { receiveIntoStock } from "@/server/services/receive-stock";
import { recordMovement } from "@/server/services/movements";
import { PurchaseOrder, type IPoLine, type PoStatus } from "@/server/models/purchase-order";
import { VendorInvoice, type IInvoiceLine } from "@/server/models/vendor-invoice";
import { createAuditLog } from "@/lib/audit";

export function poStatusFor(lines: Pick<IPoLine, "quantity" | "receivedQty">[], current?: PoStatus): PoStatus {
  if (current === "cancelled") return "cancelled";
  const received = lines.reduce((s, l) => s + (l.receivedQty ?? 0), 0);
  if (received <= 0) return "open";
  return lines.every((l) => (l.receivedQty ?? 0) >= l.quantity) ? "closed" : "partial";
}

export function poTotals(lines: Pick<IPoLine, "quantity" | "rate" | "receivedQty">[]) {
  const value = lines.reduce((s, l) => s + l.quantity * l.rate, 0);
  const receivedValue = lines.reduce((s, l) => s + Math.min(l.receivedQty ?? 0, l.quantity) * l.rate, 0);
  return { value, receivedValue, pendingValue: value - receivedValue };
}

export function invoiceTotals(lines: Pick<IInvoiceLine, "quantity" | "rate" | "gstPercent">[]) {
  const taxable = lines.reduce((s, l) => s + l.quantity * l.rate, 0);
  const gst = lines.reduce((s, l) => s + (l.quantity * l.rate * (l.gstPercent ?? 0)) / 100, 0);
  const r = (n: number) => Math.round(n * 100) / 100;
  return { taxable: r(taxable), gst: r(gst), total: r(taxable + gst) };
}

export class PostingError extends Error {}

/**
 * Which catalogue each item on a bill without a logistics order belongs to: the inventory (Material), or the
 * older SKU master (Product). Returns null when an item is in neither.
 */
export async function resolveItemModels(ids: string[]): Promise<Map<string, "Product" | "Material"> | null> {
  const wanted = [...new Set(ids)];
  const [materials, products] = await Promise.all([
    Material.find({ _id: { $in: wanted } }).select("_id").lean<{ _id: unknown }[]>(),
    Product.find({ _id: { $in: wanted } }).select("_id").lean<{ _id: unknown }[]>(),
  ]);
  const found = new Map<string, "Product" | "Material">(products.map((p) => [String(p._id), "Product"]));
  for (const m of materials) found.set(String(m._id), "Material");
  return wanted.every((id) => found.has(id)) ? found : null;
}

/**
 * Posts an invoice's stock movements, product prices and PO receivedQty.
 *
 * There is no multi-document transaction available here (standalone MongoDB,
 * no replica set), so this cannot be made atomic. Instead it is made
 * *resumable*: the claim moves the invoice to "posting" (not straight to
 * "posted"), each line's progress is persisted as it completes
 * (`postedLineIndex`), and a failure midway leaves the invoice in
 * "posting_failed" with the error recorded — calling postInvoice again picks
 * up from the first line that hadn't completed, instead of either being
 * permanently stuck (old behaviour: claimed straight to "posted" before any
 * work ran) or reapplying lines that already posted.
 */
export async function postInvoice(invoiceId: string, userId: string) {
  const claimed = await VendorInvoice.findOneAndUpdate(
    { _id: invoiceId, status: { $in: ["draft", "posting_failed"] } },
    { $set: { status: "posting" }, $unset: { postingError: 1 } },
    { new: true }
  );
  if (!claimed) throw new PostingError("Invoice not found, already posted, or currently posting");

  const invoice = claimed as unknown as {
    _id: mongoose.Types.ObjectId;
    invoiceNo: string;
    vendor: mongoose.Types.ObjectId;
    warehouse?: mongoose.Types.ObjectId;
    purchaseOrder?: mongoose.Types.ObjectId;
    lines: IInvoiceLine[];
    postedLineIndex: number;
    poReceivedQtyApplied: boolean;
  };

  try {
    for (let i = invoice.postedLineIndex; i < invoice.lines.length; i++) {
      const line = invoice.lines[i];
      if (line.itemModel === "Material") {
        // The inventory proper: same effect as receiving a purchase order into the godown.
        const material = await Material.findById(line.product).select("productId sheet category").lean<{ _id: mongoose.Types.ObjectId; productId: string; sheet?: string; category: string }>();
        if (!material) throw new PostingError(`Line ${i + 1}: that item is no longer in the inventory`);
        await receiveIntoStock({
          material: material._id,
          productId: material.productId,
          sheet: material.sheet || material.category,
          quantity: line.quantity,
          rate: line.rate,
          referenceNo: `Bill ${invoice.invoiceNo}`,
          vendor: invoice.vendor,
          receivedAt: new Date(),
        });
      } else {
        await recordMovement({
          type: "purchase",
          product: String(line.product),
          warehouse: String(invoice.warehouse),
          quantity: line.quantity,
          referenceType: "VendorInvoice",
          referenceId: String(invoice._id),
          notes: `Invoice ${invoice.invoiceNo}`,
          userId,
        });
        await Product.updateOne({ _id: line.product }, { $set: { purchasePrice: line.rate } });
      }
      await VendorInvoice.updateOne({ _id: invoice._id }, { $set: { postedLineIndex: i + 1 } });
    }

    if (invoice.purchaseOrder && !invoice.poReceivedQtyApplied) {
      const po = await PurchaseOrder.findById(invoice.purchaseOrder);
      if (po && po.status !== "cancelled") {
        for (const line of invoice.lines) {
          let remaining = line.quantity;
          for (const pl of po.lines as IPoLine[]) {
            if (remaining <= 0) break;
            if (String(pl.product) !== String(line.product)) continue;
            const take = Math.min(remaining, Math.max(0, pl.quantity - (pl.receivedQty ?? 0)));
            pl.receivedQty = (pl.receivedQty ?? 0) + take;
            remaining -= take;
          }
          if (remaining > 0) {
            // The invoice line delivers more than the PO still has open for that product.
            // Stock still receives the full quantity (the goods really did arrive) — this
            // just makes the otherwise-silent shortfall in PO attribution visible.
            await createAuditLog({
              userId,
              action: "update",
              module: "purchase_orders",
              recordId: String(po._id),
              newValue: {
                note: `Invoice ${invoice.invoiceNo} line for this product exceeds the PO's open quantity by ${remaining}; that excess was received into stock but is not attributed to this PO.`,
              },
            });
          }
        }
        po.status = poStatusFor(po.lines, po.status);
        await po.save();
      }
      await VendorInvoice.updateOne({ _id: invoice._id }, { $set: { poReceivedQtyApplied: true } });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while posting";
    await VendorInvoice.updateOne({ _id: invoice._id }, { $set: { status: "posting_failed", postingError: message } });
    throw err;
  }

  const posted = await VendorInvoice.findOneAndUpdate(
    { _id: invoice._id },
    { $set: { status: "posted", postedAt: new Date(), postedBy: userId } },
    { new: true }
  );

  await createAuditLog({
    userId,
    action: "post",
    module: "invoices",
    recordId: String(invoice._id),
    newValue: { invoiceNo: invoice.invoiceNo, lines: invoice.lines.length },
  });

  return posted;
}
