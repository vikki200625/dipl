import mongoose, { Schema, type Document } from "mongoose";

/**
 * Stock lot — one received PO line, kept at its own purchase rate.
 *
 * InventoryLog only keeps a single purchasePrice (overwritten by the latest
 * receipt), which cannot answer "how much of this material do we have at each
 * price we paid?". Lots fill that gap: they are created when a purchase order
 * is received into inventory and drawn down oldest-first when stock is issued
 * to a project, so every dispatch can carry the price bands it actually came
 * from.
 */
export interface IStockLot extends Document {
  material: mongoose.Types.ObjectId; // ref → Material
  productId: string;                 // copied from Material for quick lookup
  quantity: number;                  // received quantity
  remaining: number;                 // not yet issued to a project
  correctionRemoved?: number;        // taken out by count corrections and not yet put back
  rate: number;                      // numeric mirror of rateExact, for legacy reads only
  rateExact?: string;                // exact per-unit PO rate as decimal text — the source of truth
  referenceNo?: string;              // PO / order number
  vendor?: mongoose.Types.ObjectId;  // ref → Vendor
  warehouse?: mongoose.Types.ObjectId; // ref → Warehouse
  receivedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const StockLotSchema = new Schema<IStockLot>(
  {
    material: { type: Schema.Types.ObjectId, ref: "Material", required: true },
    productId: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 0 },
    remaining: { type: Number, required: true, min: 0 },
    correctionRemoved: { type: Number, min: 0 },
    rate: { type: Number, required: true, default: 0 },
    rateExact: { type: String, trim: true },
    referenceNo: { type: String, trim: true },
    vendor: { type: Schema.Types.ObjectId, ref: "Vendor" },
    warehouse: { type: Schema.Types.ObjectId, ref: "Warehouse" },
    receivedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

StockLotSchema.index({ material: 1, receivedAt: 1 });
StockLotSchema.index({ productId: 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.StockLot) mongoose.deleteModel("StockLot");

export const StockLot = mongoose.models.StockLot || mongoose.model<IStockLot>("StockLot", StockLotSchema);
