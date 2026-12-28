import mongoose, { Schema, type Document } from "mongoose";

/**
 * Project-site log — every material movement in/out of a project site.
 *
 * One entry per event. The running totals (allocated, consumed, balance)
 * for a material at a project are computed by aggregating this collection —
 * no separate summary doc is needed.
 *
 * Types:
 *   dispatch    → material leaves warehouse for the project site
 *   consumed    → material is installed / used at site
 *   returned    → material comes back from site to warehouse
 */
/** A slice of a movement at one purchase price. Old rows have none and fall back to rate/quantity. */
export interface IPriceBand {
  rate: number; // numeric mirror of rateExact, for legacy sums only
  rateExact?: string; // exact purchase rate as decimal text — the source of truth
  quantity: number;
  value: number; // numeric mirror of valueExact
  valueExact?: string; // quantity × rateExact, exact decimal text
  lot?: mongoose.Types.ObjectId;           // ref → StockLot, when this came from received stock
  referenceNo?: string;                    // PO / order number it was received against
  date?: Date;                             // the day this price applied at site
}

export interface IProjectSiteLog extends Document {
  project: mongoose.Types.ObjectId;
  material: mongoose.Types.ObjectId;       // ref → Material (the 393 Excel items)
  productId: string;                       // copied from Material for quick lookup
  type: "dispatch" | "consumed" | "returned";
  quantity: number;                        // always positive; type gives direction
  rate: number;                            // per-unit purchase price at the time (numeric mirror)
  rateExact?: string;                      // exact per-unit rate as decimal text — the source of truth
  value: number;                           // quantity × rate (numeric mirror)
  /** Pieces counted by hand for the whole send, the metres they cover, and the id its rows share (see lib/pieces). */
  pieces?: number;
  piecesFor?: number;
  sendId?: string;
  valueExact?: string;                     // exact quantity × rate as decimal text
  /** The prices this movement was actually made up of — one entry per PO rate. */
  priceBands: IPriceBand[];
  date: Date;                              // when it happened
  // For "dispatch" entries only. "requested" = a material requirement was
  // raised but stock hasn't left the warehouse yet. "in_transit" = stock has
  // left the warehouse. "delivered" = confirmed arrived at site — the only
  // stage that counts toward the project's Allocated total.
  deliveryStatus: "requested" | "in_transit" | "delivered";
  complimentary?: boolean; // legacy alias for billingType === "non-billable"
  /** Commercial nature of the line. Set when the requirement is raised and never inferred from the rate. */
  billingType: "billable" | "non-billable";
  /** Where the material came from: a vendor PO or our own inventory stock. */
  source?: "vendor" | "inventory";
  /** Vendor that supplied the material directly (non-billable POs / free issues). */
  vendor?: mongoose.Types.ObjectId;
  /** Origin reference — PO number, challan or invoice — so the cost can be traced. */
  referenceNo?: string;
  /** The PO delivery (receipt) that produced this dispatch, when it came from a split delivery. */
  deliveryReceipt?: mongoose.Types.ObjectId;
  /** Stock transfer number when this movement came from a stock transfer. */
  stockTransferNo?: string;
  reserved?: boolean;      // a "requested" entry whose quantity was already taken off quantityToDispatch when it was raised
  /** True for an entry split off a short delivery: the part of a dispatch not yet confirmed arrived. */
  shortfall?: boolean;
  requestedAt?: Date;      // when the requirement was raised; `date` becomes the day it was actually sent
  expectedDate?: Date;     // for "requested" entries — when the project needs this material by
  deliveredAt?: Date;
  deliveredBy?: mongoose.Types.ObjectId;
  /** Who took delivery at site for a direct dispatch — name and phone, not a user account. */
  receiverName?: string;
  receiverPhone?: string;
  note?: string;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const PriceBandSchema = new Schema<IPriceBand>(
  {
    rate: { type: Number, required: true, default: 0 },
    rateExact: { type: String, trim: true },
    quantity: { type: Number, required: true, min: 0 },
    value: { type: Number, default: 0 },
    valueExact: { type: String, trim: true },
    lot: { type: Schema.Types.ObjectId, ref: "StockLot" },
    referenceNo: { type: String, trim: true },
    date: { type: Date },
  },
  { _id: false }
);

const ProjectSiteLogSchema = new Schema<IProjectSiteLog>(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    material: { type: Schema.Types.ObjectId, ref: "Material", required: true },
    productId: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ["dispatch", "consumed", "returned"],
      required: true,
    },
    quantity: { type: Number, required: true, min: 0 },
    pieces: { type: Number, min: 0 },
    piecesFor: { type: Number, min: 0 },
    sendId: { type: String },
    rate: { type: Number, required: true, default: 0 },
    value: { type: Number, default: 0 },
    rateExact: { type: String, trim: true },
    valueExact: { type: String, trim: true },
    priceBands: { type: [PriceBandSchema], default: [] },
    date: { type: Date, required: true, default: Date.now },
    deliveryStatus: { type: String, enum: ["requested", "in_transit", "delivered"], default: "delivered" },
    complimentary: { type: Boolean, default: false },
    billingType: { type: String, enum: ["billable", "non-billable"], default: "billable" },
    source: { type: String, enum: ["vendor", "inventory"], default: "inventory" },
    vendor: { type: Schema.Types.ObjectId, ref: "Vendor" },
    referenceNo: { type: String, trim: true },
    deliveryReceipt: { type: Schema.Types.ObjectId, ref: "DeliveryReceipt" },
    /** Stock transfer number when this movement came from a stock transfer. */
    stockTransferNo: { type: String, trim: true },
    reserved: { type: Boolean, default: false },
    shortfall: { type: Boolean, default: false },
    requestedAt: { type: Date },
    expectedDate: { type: Date },
    deliveredAt: { type: Date },
    deliveredBy: { type: Schema.Types.ObjectId, ref: "User" },
    receiverName: { type: String, trim: true },
    receiverPhone: { type: String, trim: true },
    note: { type: String, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

ProjectSiteLogSchema.index({ project: 1, material: 1, date: -1 });
ProjectSiteLogSchema.index({ material: 1 });
ProjectSiteLogSchema.index({ productId: 1 });
ProjectSiteLogSchema.index({ date: -1 });
ProjectSiteLogSchema.index({ project: 1, date: -1 });
ProjectSiteLogSchema.index({ type: 1, deliveryStatus: 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.ProjectSiteLog) mongoose.deleteModel("ProjectSiteLog");

export const ProjectSiteLog =
  mongoose.models.ProjectSiteLog ||
  mongoose.model<IProjectSiteLog>("ProjectSiteLog", ProjectSiteLogSchema);
