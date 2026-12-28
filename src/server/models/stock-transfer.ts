import mongoose, { Schema, type Document } from "mongoose";

/**
 * Stock transfer — moves material from one place to another without a vendor
 * or a client involved: project → project, or project → inventory. (Inventory
 * → project already exists as the ordinary dispatch flow and isn't duplicated
 * here.) The document is the record of the move; the actual bookkeeping is a
 * "returned" ProjectSiteLog on the sending project and either a delivered
 * "dispatch" ProjectSiteLog (destination is a project — so it shows up on
 * that project's GRN immediately) or an InventoryLog top-up (destination is
 * inventory), exactly mirroring how every other movement in this app works.
 */
export type TransferParty = "project" | "inventory";

import { BILLING_TYPES, type BillingType } from "./material";

export interface IStockTransferLine {
  material: mongoose.Types.ObjectId;
  productId: string;
  name: string;
  make?: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  quantity: number;
  /** Pieces counted by hand for the whole send, the metres they cover, and the id its rows share (see lib/pieces). */
  pieces?: number;
  piecesFor?: number;
  sendId?: string;
  rate: number;
  value: number;
  /** Billing nature of the moved stock, as resolved from the source row. */
  billingType?: BillingType;
}

export interface IStockTransfer extends Document {
  transferNo: string;
  date: Date;
  fromType: TransferParty;
  fromProject?: mongoose.Types.ObjectId;
  toType: TransferParty;
  toProject?: mongoose.Types.ObjectId;
  lines: IStockTransferLine[];
  totalValue: number;
  /** Challan number generated when destination is a project. */
  challanNo?: string;
  senderName?: string;
  senderPhone?: string;
  receiverName?: string;
  receiverPhone?: string;
  notes?: string;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const StockTransferLineSchema = new Schema<IStockTransferLine>(
  {
    material: { type: Schema.Types.ObjectId, ref: "Material", required: true },
    productId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    make: { type: String, trim: true },
    size: { type: String, trim: true },
    unit: { type: String, required: true, trim: true },
    countedUnit: { type: String, trim: true },
    countedUnitSize: { type: Number },
    quantity: { type: Number, required: true, min: 0 },
    pieces: { type: Number, min: 0 },
    piecesFor: { type: Number, min: 0 },
    sendId: { type: String },
    rate: { type: Number, required: true, default: 0, min: 0 },
    value: { type: Number, required: true, default: 0, min: 0 },
    billingType: { type: String, enum: BILLING_TYPES, default: "billable" },
  },
  { _id: false }
);

const StockTransferSchema = new Schema<IStockTransfer>(
  {
    transferNo: { type: String, required: true, unique: true, trim: true },
    date: { type: Date, required: true, default: Date.now },
    fromType: { type: String, enum: ["project", "inventory"], required: true },
    fromProject: { type: Schema.Types.ObjectId, ref: "Project" },
    toType: { type: String, enum: ["project", "inventory"], required: true },
    toProject: { type: Schema.Types.ObjectId, ref: "Project" },
    lines: { type: [StockTransferLineSchema], validate: (v: unknown[]) => v.length > 0 },
    totalValue: { type: Number, default: 0 },
    /** Challan number generated when destination is a project. */
    challanNo: { type: String, trim: true },
    senderName: { type: String, trim: true },
    senderPhone: { type: String, trim: true },
    receiverName: { type: String, trim: true },
    receiverPhone: { type: String, trim: true },
    notes: { type: String, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

StockTransferSchema.index({ createdAt: -1 });
StockTransferSchema.index({ fromProject: 1 });
StockTransferSchema.index({ toProject: 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.StockTransfer) mongoose.deleteModel("StockTransfer");

export const StockTransfer =
  mongoose.models.StockTransfer || mongoose.model<IStockTransfer>("StockTransfer", StockTransferSchema);
