import mongoose, { Schema, type Document } from "mongoose";

/**
 * Goods received note — a challan summary of material received at a project site.
 * Physically ONE GRN per project (sequence 1), divided inside into parts
 * (1st GRN, 2nd GRN, …): each part covers the delivery lots (challans) its
 * creator assigned to it — any dates, in any order — recorded in `parts` as
 * lot-key arrays (receipt:<id> | transfer:<no> | challan:<no> |
 * supplier:<refs>@<day> | day:<day>). Legacy GRNs with only `days` are one
 * implicit part covering whole days. Quantities are not copied here: they
 * are read live from the delivered dispatches for the covered lots/days.
 */
export interface IGrnPart {
  lots: string[];
}

export interface IGrn extends Document {
  grnNo: string;
  project: mongoose.Types.ObjectId;
  sequence: number; // always 1 — one physical GRN per project (parts live inside it)
  days: string[]; // yyyy-mm-dd (UTC) dispatch days covered (derived from part lots)
  lots?: string[]; // legacy flat lot list (pre-parts GRNs; superseded by `parts`)
  parts?: IGrnPart[];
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
    lots: { type: [String], default: undefined },
    parts: { type: [new Schema<IGrnPart>({ lots: { type: [String], default: [] } }, { _id: false })], default: undefined },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

GrnSchema.index({ project: 1, sequence: 1 }, { unique: true });
GrnSchema.index({ createdAt: -1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.Grn) mongoose.deleteModel("Grn");

export const Grn = mongoose.models.Grn || mongoose.model<IGrn>("Grn", GrnSchema);
