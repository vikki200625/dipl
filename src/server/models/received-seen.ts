import mongoose, { Schema } from "mongoose";

/** What one user has already seen of the changes and material received on projects. One document per user. */
export interface IReceivedSeen {
  _id: mongoose.Types.ObjectId; // the user's id
  /** Material received before this never notified the user; set the first time they are checked. */
  from: Date;
  /** Project id → when the user last opened that project. */
  projects?: Record<string, Date>;
  /** When the user last looked at the projects list. */
  listSeen?: Date;
}

const ReceivedSeenSchema = new Schema<IReceivedSeen>(
  {
    _id: { type: Schema.Types.ObjectId, required: true },
    from: { type: Date, required: true },
    projects: { type: Schema.Types.Mixed },
    listSeen: { type: Date },
  },
  { versionKey: false }
);

export const ReceivedSeen: mongoose.Model<IReceivedSeen> =
  mongoose.models.ReceivedSeen || mongoose.model<IReceivedSeen>("ReceivedSeen", ReceivedSeenSchema);
