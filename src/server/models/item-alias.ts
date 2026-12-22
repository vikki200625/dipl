import mongoose, { Schema, type Document } from "mongoose";

/**
 * What a supplier's bill calls an item, tied to the catalogue item a person confirmed it is.
 * Scoped to the supplier (two suppliers can use the same words for different things) and learned
 * only from confirmed invoice lines, so it starts empty and grows as bills are captured.
 */
export interface IItemAlias extends Document {
  vendor: mongoose.Types.ObjectId;
  aliasKey: string; // normalised bill wording
  billText: string; // wording as printed, for display
  item: mongoose.Types.ObjectId;
  itemModel: "Product" | "Material";
  uses: number;
  lastUsedAt: Date;
}

const ItemAliasSchema = new Schema<IItemAlias>(
  {
    vendor: { type: Schema.Types.ObjectId, ref: "Vendor", required: true },
    aliasKey: { type: String, required: true },
    billText: { type: String, required: true, trim: true },
    item: { type: Schema.Types.ObjectId, refPath: "itemModel", required: true },
    itemModel: { type: String, enum: ["Product", "Material"], required: true },
    uses: { type: Number, default: 1 },
    lastUsedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

ItemAliasSchema.index({ vendor: 1, aliasKey: 1 }, { unique: true });

if (process.env.NODE_ENV !== "production" && mongoose.models.ItemAlias) mongoose.deleteModel("ItemAlias");

export const ItemAlias = mongoose.models.ItemAlias || mongoose.model<IItemAlias>("ItemAlias", ItemAliasSchema);
