import mongoose, { Schema, type Document } from "mongoose";

/**
 * Material shortage — the part of a project's material requirement that
 * inventory could not cover when it was raised. It waits on the Procurement
 * page until someone orders it.
 */
export interface IMaterialShortage extends Document {
  project: mongoose.Types.ObjectId;
  material: mongoose.Types.ObjectId;  // ref → Material
  productId: string;
  name: string;
  unit: string;
  requiredQty: number;                // what the project asked for
  availableQty: number;               // what inventory could give at that moment (reserved for the project)
  quantity: number;                   // requiredQty − availableQty — what has to be procured
  /** Billing nature resolved when the requirement was raised — the PO raised from
      this shortage should keep it instead of re-deriving from the catalogue. */
  billingType?: "billable" | "non-billable";
  status: "open" | "ordered" | "fulfilled";
  expectedDate?: Date;                // when the project needs this material by
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const MaterialShortageSchema = new Schema<IMaterialShortage>(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    material: { type: Schema.Types.ObjectId, ref: "Material", required: true },
    productId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    unit: { type: String, required: true, trim: true },
    requiredQty: { type: Number, required: true, min: 0 },
    availableQty: { type: Number, required: true, min: 0, default: 0 },
    quantity: { type: Number, required: true, min: 0 },
    billingType: { type: String, enum: ["billable", "non-billable"] },
    status: { type: String, enum: ["open", "ordered", "fulfilled"], default: "open" },
    expectedDate: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

MaterialShortageSchema.index({ status: 1, createdAt: -1 });
MaterialShortageSchema.index({ project: 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.MaterialShortage) mongoose.deleteModel("MaterialShortage");

export const MaterialShortage =
  mongoose.models.MaterialShortage || mongoose.model<IMaterialShortage>("MaterialShortage", MaterialShortageSchema);
