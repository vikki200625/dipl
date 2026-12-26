import mongoose, { Schema, type Document } from "mongoose";

export interface IInvoiceLine {
  product: mongoose.Types.ObjectId;
  /** Which catalogue `product` points into: Product for standalone bills, Material for ones captured against a logistics order. */
  itemModel: "Product" | "Material";
  /** The PO line (PrimaryOrder.lines[].lineId) this bills, when captured against a logistics order. */
  primaryOrderLine?: string;
  quantity: number;
  rate: number;
  gstPercent: number;
  /** The supplier's own wording for this item, as printed on the bill. */
  billText?: string;
}

/** One PO line's position at the moment an uploaded invoice was captured. */
export interface IPoShortageLine {
  sku?: string;
  name: string;
  ordered: number;
  remainingBefore: number;
  invoicedQty: number;
  shortQty: number;
  excessQty: number;
  /** not_sent | partial | full | already_complete — set by reconcilePo when this bill was captured. */
  status?: "not_sent" | "partial" | "full" | "already_complete";
}

export interface IVendorInvoice extends Document {
  invoiceNo: string;
  vendor: mongoose.Types.ObjectId;
  purchaseOrder?: mongoose.Types.ObjectId;
  warehouse?: mongoose.Types.ObjectId;
  date: Date;
  lines: IInvoiceLine[];
  taxable: number;
  gst: number;
  total: number;
  captureMethod: "manual" | "upload";
  status: "draft" | "posting" | "posted" | "posting_failed";
  /** How many lines' stock movement + product price update have already been applied — lets a retry resume instead of reapplying. */
  postedLineIndex: number;
  /** Whether the linked PO's receivedQty has already been updated — a separate step after all lines post. */
  poReceivedQtyApplied: boolean;
  postingError?: string;
  postedAt?: Date;
  postedBy?: mongoose.Types.ObjectId;
  /** Challan / delivery note number accompanying the goods. */
  challanNumber?: string;
  /** Who received the goods. */
  receivedBy?: string;
  /** Date the goods were received. */
  receivedAt?: Date;
  /** Linked logistics purchase order (PrimaryOrder), when invoice captured before delivery. */
  primaryOrder?: mongoose.Types.ObjectId;
  /** The delivery this invoice arrived with, once the PO receipt is recorded. */
  deliveryReceipt?: mongoose.Types.ObjectId;
  notes?: string;
  /** PO shortage snapshot taken when this bill was read from an uploaded PDF (display only). */
  poShortage?: IPoShortageLine[];
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const InvoiceLineSchema = new Schema<IInvoiceLine>(
  {
    // Logistics-linked invoice lines point into the Material catalogue instead of Product.
    // refPath is resolved from the document root, so it must be the full dotted path
    // ("lines.itemModel"); a bare "itemModel" is never found and populate silently
    // leaves the line unpopulated, hiding the SKU and name in the bill view.
    product: { type: Schema.Types.ObjectId, refPath: "lines.itemModel", required: true },
    itemModel: { type: String, enum: ["Product", "Material"], default: "Product" },
    primaryOrderLine: { type: String, trim: true },
    quantity: { type: Number, required: true, min: 0 },
    rate: { type: Number, required: true, min: 0 },
    gstPercent: { type: Number, default: 18, min: 0, max: 28 },
    billText: { type: String, trim: true, maxlength: 300 },
  },
  { _id: false }
);

const VendorInvoiceSchema = new Schema<IVendorInvoice>(
  {
    invoiceNo: { type: String, required: true, trim: true },
    vendor: { type: Schema.Types.ObjectId, ref: "Vendor", required: true },
    purchaseOrder: { type: Schema.Types.ObjectId, ref: "PurchaseOrder" },
    // Optional: invoices captured against a PrimaryOrder don't move stock here (delivery does).
    warehouse: { type: Schema.Types.ObjectId, ref: "Warehouse" },
    date: { type: Date, required: true },
    lines: { type: [InvoiceLineSchema], default: [] },
    taxable: { type: Number, required: true },
    gst: { type: Number, required: true },
    total: { type: Number, required: true },
    captureMethod: { type: String, enum: ["manual", "upload"], default: "manual" },
    status: { type: String, enum: ["draft", "posting", "posted", "posting_failed"], default: "draft" },
    postedLineIndex: { type: Number, default: 0 },
    poReceivedQtyApplied: { type: Boolean, default: false },
    postingError: { type: String },
    postedAt: { type: Date },
    postedBy: { type: Schema.Types.ObjectId, ref: "User" },
    challanNumber: { type: String, trim: true },
    receivedBy: { type: String, trim: true },
    receivedAt: { type: Date },
    primaryOrder: { type: Schema.Types.ObjectId, ref: "PrimaryOrder" },
    deliveryReceipt: { type: Schema.Types.ObjectId, ref: "DeliveryReceipt" },
    notes: { type: String },
    poShortage: {
      type: [
        {
          sku: { type: String, trim: true },
          name: { type: String, required: true, trim: true },
          ordered: { type: Number, default: 0 },
          remainingBefore: { type: Number, default: 0 },
          invoicedQty: { type: Number, default: 0 },
          shortQty: { type: Number, default: 0 },
          excessQty: { type: Number, default: 0 },
          status: { type: String, enum: ["not_sent", "partial", "full", "already_complete"] },
        },
      ],
      default: undefined,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

VendorInvoiceSchema.index({ vendor: 1, invoiceNo: 1 }, { unique: true });
VendorInvoiceSchema.index({ status: 1, date: -1 });
VendorInvoiceSchema.index({ primaryOrder: 1, date: -1 });

export const VendorInvoice =
  mongoose.models.VendorInvoice || mongoose.model<IVendorInvoice>("VendorInvoice", VendorInvoiceSchema);
