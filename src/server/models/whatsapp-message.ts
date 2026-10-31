import mongoose, { Schema, type Document } from "mongoose";

/**
 * One WhatsApp message, in or out, keyed by the contact's phone (digits with
 * country code). The conversation list is derived by aggregating this
 * collection — there is no separate "contact" record to create first.
 */
export interface IWhatsAppMessage extends Document {
  direction: "in" | "out";
  phone: string;
  contactName?: string;
  type: string; // text, template, button, interactive, image, document, ...
  text: string; // human-readable preview/content
  templateName?: string;
  waMessageId?: string;
  status: "sent" | "delivered" | "read" | "failed" | "received";
  error?: string;
  sentByName?: string; // admin who sent it, for ad-hoc outbound messages
  createdAt: Date;
  updatedAt: Date;
}

const WhatsAppMessageSchema = new Schema<IWhatsAppMessage>(
  {
    direction: { type: String, enum: ["in", "out"], required: true },
    phone: { type: String, required: true, trim: true },
    contactName: { type: String, trim: true },
    type: { type: String, required: true },
    text: { type: String, default: "" },
    templateName: { type: String },
    waMessageId: { type: String },
    status: { type: String, enum: ["sent", "delivered", "read", "failed", "received"], required: true },
    error: { type: String },
    sentByName: { type: String },
  },
  { timestamps: true }
);

WhatsAppMessageSchema.index({ phone: 1, createdAt: 1 });
WhatsAppMessageSchema.index({ waMessageId: 1 });

export const WhatsAppMessage =
  mongoose.models.WhatsAppMessage || mongoose.model<IWhatsAppMessage>("WhatsAppMessage", WhatsAppMessageSchema);
