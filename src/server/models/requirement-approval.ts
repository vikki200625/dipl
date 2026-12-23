import mongoose, { Schema, type Document } from "mongoose";

/**
 * A material requirement that would take a project over its expected (BOQ) quantity.
 * It is held here, outside the site log, until someone approves it: nothing is reserved,
 * dispatched or counted as requested before then.
 */
export interface IRequirementApproval extends Document {
  project: mongoose.Types.ObjectId;
  material: mongoose.Types.ObjectId;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  quantity: number;
  /** BOQ position when it was raised, so the approver sees why it was held. */
  planned: number;
  asked: number;
  overBy: number;
  rate: number;
  billingType: "billable" | "non-billable";
  expectedDate: Date;
  note?: string;
  status: "pending" | "approved" | "rejected";
  createdBy?: mongoose.Types.ObjectId;
  decidedBy?: mongoose.Types.ObjectId;
  decidedAt?: Date;
  decisionNote?: string;
  createdAt: Date;
  updatedAt: Date;
}

const RequirementApprovalSchema = new Schema<IRequirementApproval>(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    material: { type: Schema.Types.ObjectId, ref: "Material", required: true },
    productId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    size: { type: String, trim: true },
    unit: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 0 },
    planned: { type: Number, required: true, min: 0 },
    asked: { type: Number, required: true, min: 0 },
    overBy: { type: Number, required: true, min: 0 },
    rate: { type: Number, default: 0, min: 0 },
    billingType: { type: String, enum: ["billable", "non-billable"], default: "billable" },
    expectedDate: { type: Date, required: true },
    note: { type: String, trim: true },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    decidedBy: { type: Schema.Types.ObjectId, ref: "User" },
    decidedAt: { type: Date },
    decisionNote: { type: String, trim: true },
  },
  { timestamps: true }
);

RequirementApprovalSchema.index({ status: 1, createdAt: -1 });
RequirementApprovalSchema.index({ project: 1, status: 1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.RequirementApproval) mongoose.deleteModel("RequirementApproval");

export const RequirementApproval =
  mongoose.models.RequirementApproval || mongoose.model<IRequirementApproval>("RequirementApproval", RequirementApprovalSchema);
