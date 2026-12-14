import mongoose, { Schema, type Document } from "mongoose";

/**
 * Goods received note — a challan summary of material received at a project site.
 * Exactly ONE GRN per project (sequence 1): generating again appends the newly
 * delivered days to its `days` list rather than creating a per-day GRN. The
 * quantities are not copied here: they are read live from the delivered
 * dispatches for the listed days.
 */
export interface IGrn extends Document {
  grnNo: string;
  project: mongoose.Types.ObjectId;
  sequence: number; // nth GRN for this project
  days: string[]; // yyyy-mm-dd (UTC) dispatch days, same day-bucketing as challans
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const GrnSchema = new Schema<IGrn>(
  {
    grnNo: { type: String, required: true, unique: true, trim: true },
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    sequence: { type: Number, required: true, min: 1 },
    days: { type: [String], validate: (v: unknown[]) => v.length > 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

GrnSchema.index({ project: 1, sequence: 1 }, { unique: true });
GrnSchema.index({ createdAt: -1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.Grn) mongoose.deleteModel("Grn");

export const Grn = mongoose.models.Grn || mongoose.model<IGrn>("Grn", GrnSchema);
