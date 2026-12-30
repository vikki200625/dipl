import mongoose, { Schema } from "mongoose";

/** Kinds about one material carry its name and quantity; the rest carry a ready sentence in `text`. */
export const MATERIAL_CHANGES = ["sent", "received", "returned", "moved", "consumed"] as const;
export const OTHER_CHANGES = ["transfer", "boq", "status", "dates", "manager", "cost"] as const;
export type MaterialChangeKind = (typeof MATERIAL_CHANGES)[number];
export type OtherChangeKind = (typeof OTHER_CHANGES)[number];

/** Something that happened on a project that people should be told about. Never holds an amount of money. */
export interface IProjectChange {
  _id: mongoose.Types.ObjectId;
  project: mongoose.Types.ObjectId;
  kind: MaterialChangeKind | OtherChangeKind;
  text?: string;
  item?: mongoose.Types.ObjectId;
  name?: string;
  unit?: string;
  quantity?: number;
  /** Sent but not arrived, on a "received" change. */
  short?: number;
  note?: string;
  /** Who did it; null when it came from outside the app, such as a WhatsApp reply. */
  user: mongoose.Types.ObjectId | null;
  byName?: string;
  at: Date;
}

const ProjectChangeSchema = new Schema<IProjectChange>(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    kind: { type: String, enum: [...MATERIAL_CHANGES, ...OTHER_CHANGES], required: true },
    text: { type: String },
    item: { type: Schema.Types.ObjectId },
    name: { type: String },
    unit: { type: String },
    quantity: { type: Number },
    short: { type: Number },
    note: { type: String },
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    byName: { type: String },
    at: { type: Date, required: true },
  },
  { versionKey: false }
);

ProjectChangeSchema.index({ project: 1, at: -1 });

export const ProjectChange: mongoose.Model<IProjectChange> =
  mongoose.models.ProjectChange || mongoose.model<IProjectChange>("ProjectChange", ProjectChangeSchema);
