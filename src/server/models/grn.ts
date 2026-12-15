import mongoose, { Schema, type Document } from "mongoose";

/**
 * Goods received note — a challan summary of material received at a project site.
 * A project has a sequence of GRNs (1st, 2nd, …): each GRN covers the delivery
 * lots (challans) its creator selected — any dates, in any order — recorded in
 * `lots` as column keys (receipt:<id> | transfer:<no> | challan:<no> |
 * supplier:<refs>@<day> | day:<day>). Legacy GRNs created before lots existed
 * cover whole days instead (`days`, no lots). Quantities are not copied here:
 * they are read live from the delivered dispatches for the covered lots/days.
 */
export interface IGrn extends Document {
  grnNo: string;
  project: mongoose.Types.ObjectId;
  sequence: number; // nth GRN for this project
  days: string[]; // yyyy-mm-dd (UTC) dispatch days covered (derived from lots on new GRNs)
  lots?: string[]; // challan/lot column keys covered by this GRN (absent on legacy day-based GRNs)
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
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

GrnSchema.index({ project: 1, sequence: 1 }, { unique: true });
GrnSchema.index({ createdAt: -1 });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.Grn) mongoose.deleteModel("Grn");

export const Grn = mongoose.models.Grn || mongoose.model<IGrn>("Grn", GrnSchema);
