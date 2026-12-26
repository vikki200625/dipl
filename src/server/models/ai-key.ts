import mongoose, { Schema, type Document } from "mongoose";

/** An AI provider key entered by an Admin. Only the encrypted form is ever stored. */
export interface IAiKey extends Document {
  provider: string;
  /** Encrypted key (see lib/secret-box). Left out of every query unless asked for by name. */
  sealed: string;
  last4: string;
  /** Lowest is asked first; the others are backups. */
  rank: number;
  updatedBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const AiKeySchema = new Schema<IAiKey>(
  {
    provider: { type: String, required: true, unique: true },
    sealed: { type: String, required: true, select: false },
    last4: { type: String, required: true },
    rank: { type: Number, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

export const AiKey: mongoose.Model<IAiKey> = mongoose.models.AiKey || mongoose.model<IAiKey>("AiKey", AiKeySchema);
