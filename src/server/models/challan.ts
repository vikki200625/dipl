import mongoose, { Schema, type Document } from "mongoose";

/**
 * Delivery challan — the transport document for everything dispatched to one
 * project on one day. The goods themselves are not copied here: the lines are
 * read live from the project's in-transit / delivered dispatches for that day,
 * so this only stores the document number and the transport details.
 */
export const TRANSPORT_MODES = ["Road", "Rail", "Air"] as const;

export interface IChallan extends Document {
  challanNo: string;
  project: mongoose.Types.ObjectId;
  dispatchDate: string; // yyyy-mm-dd (UTC), same day-bucketing as the Dispatched page
  /** Which journey this challan covers: a vendor-supplied delivery, or straight out of our inventory. */
  source: "vendor" | "inventory";
  /** When the challan was generated from a stock transfer, this links to that transfer. */
  stockTransferNo?: string;
  transportMode: (typeof TRANSPORT_MODES)[number];
  vehicleNumber?: string;
  ewayBillNo?: string;
  reason: string;
  placeOfSupply?: string;
  timeOfSupply?: string;
  /** Consignee's GSTIN, state and state code — the client enters these manually, since they aren't captured anywhere else. */
  consigneeGst?: string;
  consigneeStateName?: string;
  consigneeStateCode?: string;
  gstPercent: number;
  /** What the delivery actually cost (freight/transport charges), entered with the vehicle details. */
  deliveryCost?: number;
  /** Opaque id that lets the PDF be fetched without a login — e.g. by Meta's servers for a WhatsApp attachment. */
  shareToken?: string;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ChallanSchema = new Schema<IChallan>(
  {
    challanNo: { type: String, required: true, unique: true, trim: true },
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    dispatchDate: { type: String, required: true },
    source: { type: String, enum: ["vendor", "inventory"], required: true, default: "inventory" },
    /** When the challan was generated from a stock transfer, this links to that transfer. */
    stockTransferNo: { type: String, trim: true, sparse: true },
    transportMode: { type: String, enum: TRANSPORT_MODES, default: "Road" },
    vehicleNumber: { type: String, trim: true },
    ewayBillNo: { type: String, trim: true },
    reason: { type: String, trim: true, default: "Transfer" },
    placeOfSupply: { type: String, trim: true },
    timeOfSupply: { type: String, trim: true },
    consigneeGst: { type: String, trim: true },
    consigneeStateName: { type: String, trim: true },
    consigneeStateCode: { type: String, trim: true },
    gstPercent: { type: Number, default: 18, min: 0, max: 28 },
    deliveryCost: { type: Number, min: 0 },
    shareToken: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

/** Ordinary challans: unique per project/date/source. */
ChallanSchema.index(
  { project: 1, dispatchDate: 1, source: 1 },
  { unique: true, partialFilterExpression: { stockTransferNo: { $exists: false } } }
);
/** Transfer challans: unique per stockTransferNo. */
ChallanSchema.index(
  { stockTransferNo: 1 },
  { unique: true, partialFilterExpression: { stockTransferNo: { $exists: true } } }
);
ChallanSchema.index({ createdAt: -1 });
ChallanSchema.index({ shareToken: 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.Challan) mongoose.deleteModel("Challan");

export const Challan = mongoose.models.Challan || mongoose.model<IChallan>("Challan", ChallanSchema);
