import mongoose, { Schema, type Document } from "mongoose";

export interface ICategory extends Document {
  name: string;
  /** Short unique prefix used to auto-generate SKU codes for materials in this
   * category, e.g. "PF" → "PF-001", "PF-002". Uppercase letters/digits, 2-6. */
  code: string;
  parent?: mongoose.Types.ObjectId;
  description?: string;
  isDeleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const CategorySchema = new Schema<ICategory>(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, trim: true, uppercase: true, unique: true },
    parent: { type: Schema.Types.ObjectId, ref: "Category" },
    description: { type: String, trim: true },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

CategorySchema.index({ parent: 1 });

export const Category =
  mongoose.models.Category || mongoose.model<ICategory>("Category", CategorySchema);
