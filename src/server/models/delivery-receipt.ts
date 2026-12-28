import mongoose, { Schema, type Document } from "mongoose";

/**
 * One physical delivery against a purchase order.
 *
 * A PO can arrive in several lots (a 6-line order where the vendor sends 3
 * items now and 3 later, possibly with a different invoice each time). Each
 * receipt records exactly which lines and quantities arrived, so the PO can
 * show Ordered / Received / Balance and every invoice can be tied to the
 * delivery it billed.
 */
export interface IDeliveryReceiptLine {
  /** PrimaryOrder.lines[].lineId this receipt belongs to. */
  lineId: string;
  material: mongoose.Types.ObjectId;
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  /** Pipe only: pieces counted by hand on this delivery. */
  pieces?: number;
  rate: number;
}

export interface IDeliveryReceipt extends Document {
  primaryOrder: mongoose.Types.ObjectId;
  /**
   * Supplier invoice(s) this delivery was billed on. Usually one, but a single
   * lot can be billed across more than one invoice (e.g. two were captured
   * before this delivery was ever recorded) — every challan number among them
   * should still show up on the GRN.
   */
  invoices: mongoose.Types.ObjectId[];
  /** Supplier's own challan / delivery-note number for this lot. */
  challanNumber?: string;
  receivedBy?: string;
  receivedAt: Date;
  lines: IDeliveryReceiptLine[];
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ReceiptLineSchema = new Schema<IDeliveryReceiptLine>(
  {
    lineId: { type: String, required: true, trim: true },
    material: { type: Schema.Types.ObjectId, ref: "Material", required: true },
    productId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    unit: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 0 },
    pieces: { type: Number, min: 0 },
    rate: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const DeliveryReceiptSchema = new Schema<IDeliveryReceipt>(
  {
    primaryOrder: { type: Schema.Types.ObjectId, ref: "PrimaryOrder", required: true },
    invoices: { type: [Schema.Types.ObjectId], ref: "VendorInvoice", default: [] },
    challanNumber: { type: String, trim: true },
    receivedBy: { type: String, trim: true },
    receivedAt: { type: Date, required: true, default: Date.now },
    lines: { type: [ReceiptLineSchema], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

DeliveryReceiptSchema.index({ primaryOrder: 1, receivedAt: 1 });
DeliveryReceiptSchema.index({ primaryOrder: 1, "lines.lineId": 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.DeliveryReceipt) mongoose.deleteModel("DeliveryReceipt");

export const DeliveryReceipt =
  mongoose.models.DeliveryReceipt || mongoose.model<IDeliveryReceipt>("DeliveryReceipt", DeliveryReceiptSchema);
