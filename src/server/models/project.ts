import mongoose, { Schema, type Document } from "mongoose";
import type { ProjectStatus, Priority } from "@/types";

export interface IProject extends Document {
  projectId: string;
  name: string;
  customer: mongoose.Types.ObjectId;
  projectType?: string;
  description?: string;
  startDate?: Date;
  expectedCompletionDate?: Date;
  actualCompletionDate?: Date;
  projectManager?: mongoose.Types.ObjectId;
  projectEngineer?: mongoose.Types.ObjectId;
  assignedTeam: mongoose.Types.ObjectId[];
  status: ProjectStatus;
  priority: Priority;
  budget?: number;
  /** Customer's GSTIN, recorded against this project and printed on its tax documents. */
  customerGst?: string;
  /** State where the work is delivered — decides CGST + SGST (Maharashtra) vs IGST. */
  placeOfSupply?: string;
  location?: string;
  latitude?: number;
  longitude?: number;
  progress: number;
  notes?: string;
  isDeleted: boolean;
  /** Soft-delete trail — restored from Deleted items for 30 days. */
  deletedAt?: Date;
  deletedBy?: mongoose.Types.ObjectId;
  deletedByName?: string;
  deleteApprovedBy?: string;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ProjectSchema = new Schema<IProject>(
  {
    projectId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    customer: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
    projectType: { type: String, trim: true },
    description: { type: String },
    startDate: { type: Date },
    expectedCompletionDate: { type: Date },
    actualCompletionDate: { type: Date },
    projectManager: { type: Schema.Types.ObjectId, ref: "Employee" },
    projectEngineer: { type: Schema.Types.ObjectId, ref: "Employee" },
    assignedTeam: [{ type: Schema.Types.ObjectId, ref: "Employee" }],
    status: {
      type: String,
      enum: ["draft", "planning", "approved", "active", "on_hold", "delayed", "completed", "cancelled"],
      default: "draft",
    },
    priority: {
      type: String,
      enum: ["low", "medium", "high", "critical"],
      default: "medium",
    },
    budget: { type: Number, validate: { validator: (v: number) => v == null || Number.isFinite(v), message: "Budget must be a finite number" } },
    customerGst: { type: String, trim: true, uppercase: true },
    placeOfSupply: { type: String, trim: true, default: "Maharashtra" },
    location: { type: String, trim: true },
    latitude: { type: Number, min: -90, max: 90 },
    longitude: { type: Number, min: -180, max: 180 },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    notes: { type: String },
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User" },
    deletedByName: { type: String },
    deleteApprovedBy: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

ProjectSchema.index({ status: 1 });
ProjectSchema.index({ customer: 1 });
ProjectSchema.index({ isDeleted: 1, status: 1 });
ProjectSchema.index({ name: "text", projectId: "text" });

// In dev, hot reload re-runs this file; drop the cached model so schema changes apply without a restart.
if (process.env.NODE_ENV !== "production" && mongoose.models.Project) mongoose.deleteModel("Project");

export const Project =
  mongoose.models.Project || mongoose.model<IProject>("Project", ProjectSchema);
