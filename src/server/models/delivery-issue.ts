import mongoose, { Schema, type Document } from "mongoose";

/**
 * An issue reported over WhatsApp against a delivery — someone tapped
 * "Report an issue" on the in-transit message, described the problem, and
 * optionally attached a photo (stored inline; this app has no file bucket).
 */
export interface IDeliveryIssue extends Document {
  project: mongoose.Types.ObjectId;
  notice: mongoose.Types.ObjectId;
  reporterName: string;
  reporterPhone: string;
  description: string;
  photo?: Buffer;
  photoMimeType?: string;
  status: "open" | "resolved";
  resolvedAt?: Date;
  resolvedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const DeliveryIssueSchema = new Schema<IDeliveryIssue>(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    notice: { type: Schema.Types.ObjectId, ref: "DeliveryNotice", required: true },
    reporterName: { type: String, required: true, trim: true },
    reporterPhone: { type: String, required: true, trim: true },
    description: { type: String, required: true },
    photo: { type: Buffer },
    photoMimeType: { type: String },
    status: { type: String, enum: ["open", "resolved"], default: "open" },
    resolvedAt: { type: Date },
    resolvedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

DeliveryIssueSchema.index({ project: 1, createdAt: -1 });
DeliveryIssueSchema.index({ status: 1, createdAt: -1 });

export const DeliveryIssue =
  mongoose.models.DeliveryIssue || mongoose.model<IDeliveryIssue>("DeliveryIssue", DeliveryIssueSchema);
