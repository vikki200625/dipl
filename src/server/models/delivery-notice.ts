import mongoose, { Schema, type Document } from "mongoose";

/**
 * One WhatsApp "material is on its way" message sent to a project in-charge.
 * Its id rides inside the "Material delivered" button, so a tap on that button
 * maps back to exactly the dispatch entries the message was about.
 */
export interface IDeliveryNotice extends Document {
  project: mongoose.Types.ObjectId;
  logs: mongoose.Types.ObjectId[];  // ProjectSiteLog entries covered by this message
  recipientName: string;
  recipientPhone: string;           // digits only, with country code
  waMessageId?: string;
  status: "sent" | "failed" | "confirmed";
  error?: string;
  confirmedAt?: Date;
  /** Where the "Report an issue" conversation is at for this notice, if someone tapped that button. */
  issueState?: "awaiting_description" | "awaiting_photo";
  issueDescription?: string;
  createdAt: Date;
  updatedAt: Date;
}

const DeliveryNoticeSchema = new Schema<IDeliveryNotice>(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    logs: [{ type: Schema.Types.ObjectId, ref: "ProjectSiteLog" }],
    recipientName: { type: String, required: true, trim: true },
    recipientPhone: { type: String, required: true, trim: true },
    waMessageId: { type: String },
    status: { type: String, enum: ["sent", "failed", "confirmed"], default: "sent" },
    error: { type: String },
    confirmedAt: { type: Date },
    issueState: { type: String, enum: ["awaiting_description", "awaiting_photo"] },
    issueDescription: { type: String },
  },
  { timestamps: true }
);

DeliveryNoticeSchema.index({ waMessageId: 1 });
DeliveryNoticeSchema.index({ project: 1, createdAt: -1 });

export const DeliveryNotice =
  mongoose.models.DeliveryNotice || mongoose.model<IDeliveryNotice>("DeliveryNotice", DeliveryNoticeSchema);
