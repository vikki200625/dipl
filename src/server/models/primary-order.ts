import mongoose, { Schema, type Document } from "mongoose";
import { BILLING_TYPES, type BillingType } from "./material";

/**
 * Primary order — the first-draft purchase order flow:
 * pick a vendor, pick materials (from the Excel-imported catalogue),
 * pick a destination (warehouse / inventory, or straight to a project site).
 */
export const PRIMARY_ORDER_DESTINATIONS = ["inventory", "project"] as const;
export type PrimaryOrderDestination = (typeof PRIMARY_ORDER_DESTINATIONS)[number];

export interface IPrimaryOrderLine {
  /** Stable id for this line, so partial receipts and invoices can point at it. */
  lineId: string;
  material: mongoose.Types.ObjectId;  // ref → Material
  productId: string;                  // copied for quick display
  name: string;
  make?: string;                      // brand, printed after the name on the PO ("Name / Make")
  size?: string;                      // printed in its own column on the PO
  unit: string;
  /** How this item is counted at site when it differs from `unit` (copied from the material at PO creation, e.g. 6 Mtr = 1 PCS) — printed as a dual quantity on the PO. */
  countedUnit?: string;
  countedUnitSize?: number;
  quantity: number;                   // ordered quantity
  /** Pipe only: pieces typed by hand beside the metres, printed as "63 MTR (10 pc)". */
  pieces?: number;
  receivedQty: number;                // how much has actually arrived across all receipts
  rate: number;
  amount: number;                     // quantity × rate
  /** Per-line billing nature. Defaults from the material, overridable on this PO. */
  billingType: BillingType;
  /** Free-text note typed against this line — e.g. "25 MTR X 22 ROLL" — printed under the item description on the PO. */
  remark?: string;
}

export interface IPrimaryOrder extends Document {
  orderNo: string;
  vendor: mongoose.Types.ObjectId;    // ref → Vendor
  lines: IPrimaryOrderLine[];
  totalAmount: number;
  freight?: number;                   // extra charge added before GST
  gstPercent?: number;                // total GST rate, split equally into SGST + CGST on the PO document
  paymentTerms?: string;
  /** Date the PO is issued for — can be backdated; createdAt remains when it was recorded. */
  orderDate?: Date;
  expectedDate: Date;
  destination: PrimaryOrderDestination;
  /** Person at the receiving end (warehouse or site) and their mobile, printed on the PO. */
  contactPerson?: string;
  contactNumber?: string;
  project?: mongoose.Types.ObjectId;  // required when destination === "project"
  notes?: string;
  status: "draft" | "placed" | "partial" | "delivered";
  /** Whole-PO billing nature, derived from the lines: non-billable only when every line is. */
  billingType: "billable" | "non-billable";
  isDeleted?: boolean;
  deletedAt?: Date;
  deletedBy?: mongoose.Types.ObjectId;
  deletedByName?: string;
  deleteApprovedBy?: string;
  deliveredAt?: Date;
  deliveredBy?: mongoose.Types.ObjectId;
  /** Set while a delivery is being recorded, so two clicks cannot both post stock. */
  deliveryInFlight?: boolean;
  deliveryInFlightAt?: Date;
  /** Supplier invoice captured before delivery (see /api/primary-orders/:id/invoice). */
  invoiceCaptured?: boolean;
  invoiceId?: mongoose.Types.ObjectId;
  invoiceNo?: string;
  /** After a partial delivery: when the items still pending are expected. Cleared once everything has arrived. */
  balanceExpectedDate?: Date;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const PrimaryOrderLineSchema = new Schema<IPrimaryOrderLine>(
  {
    lineId: { type: String, required: true, trim: true },
    material: { type: Schema.Types.ObjectId, ref: "Material", required: true },
    productId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    make: { type: String, trim: true },
    size: { type: String, trim: true },
    unit: { type: String, required: true, trim: true },
    countedUnit: { type: String, trim: true },
    countedUnitSize: { type: Number, min: 0 },
    quantity: { type: Number, required: true, min: 0 },
    pieces: { type: Number, min: 0 },
    receivedQty: { type: Number, default: 0, min: 0 },
    rate: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true, min: 0 },
    billingType: { type: String, enum: BILLING_TYPES, default: "billable", required: true },
    remark: { type: String, trim: true },
  },
  { _id: false }
);

const PrimaryOrderSchema = new Schema<IPrimaryOrder>(
  {
    orderNo: { type: String, required: true, unique: true, trim: true },
    vendor: { type: Schema.Types.ObjectId, ref: "Vendor", required: true },
    lines: { type: [PrimaryOrderLineSchema], validate: (v: unknown[]) => v.length > 0 },
    totalAmount: { type: Number, default: 0 },
    freight: { type: Number, default: 0, min: 0 },
    gstPercent: { type: Number, default: 18, min: 0, max: 28 },
    paymentTerms: { type: String, trim: true },
    orderDate: { type: Date },
    expectedDate: { type: Date, required: true },
    destination: { type: String, enum: PRIMARY_ORDER_DESTINATIONS, required: true, default: "inventory" },
    contactPerson: { type: String, trim: true },
    contactNumber: { type: String, trim: true },
    project: { type: Schema.Types.ObjectId, ref: "Project" },
    notes: { type: String, trim: true },
    status: { type: String, enum: ["draft", "placed", "partial", "delivered"], default: "placed" },
    billingType: { type: String, enum: ["billable", "non-billable"], default: "billable" },
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User" },
    deletedByName: { type: String },
    deleteApprovedBy: { type: String },
    deliveredAt: { type: Date },
    deliveredBy: { type: Schema.Types.ObjectId, ref: "User" },
    deliveryInFlight: { type: Boolean, default: false },
    deliveryInFlightAt: { type: Date },
    invoiceCaptured: { type: Boolean, default: false },
    invoiceId: { type: Schema.Types.ObjectId, ref: "VendorInvoice" },
    invoiceNo: { type: String, trim: true },
    balanceExpectedDate: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

PrimaryOrderSchema.index({ vendor: 1 });
PrimaryOrderSchema.index({ createdAt: -1 });
PrimaryOrderSchema.index({ project: 1 });
PrimaryOrderSchema.index({ destination: 1, status: 1, expectedDate: 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.PrimaryOrder) mongoose.deleteModel("PrimaryOrder");

export const PrimaryOrder =
  mongoose.models.PrimaryOrder || mongoose.model<IPrimaryOrder>("PrimaryOrder", PrimaryOrderSchema);
