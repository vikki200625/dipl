import mongoose from "mongoose";
import { Project } from "@/server/models/project";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { ReceivedSeen } from "@/server/models/received-seen";

/** On a user's first check, material received in the last few days counts as new; anything older doesn't. */
const FIRST_CHECK_DAYS = 7;
const firstFrom = () => new Date(Date.now() - FIRST_CHECK_DAYS * 86_400_000);

export interface ReceivedItem {
  materialId: string;
  name: string;
  size?: string;
  make?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  quantity: number;
  receivedAt: string | Date;
}

export interface ReceivedProject {
  id: string;
  code: string;
  name: string;
  receivedAt: string | Date;
  items: ReceivedItem[];
}

/** What this user has seen so far, started on their first check. */
export function seenBy(userId: string) {
  return ReceivedSeen.findOneAndUpdate({ _id: userId }, { $setOnInsert: { from: firstFrom() } }, { upsert: true, new: true }).lean();
}

/**
 * Projects with material confirmed at site since this user last opened them, newest first.
 * Read from the delivery records themselves, so every way of confirming a delivery counts.
 * `onlyProjects` limits it to a Project Manager's own projects.
 */
export async function unseenReceived(userId: string, onlyProjects?: string[]): Promise<ReceivedProject[]> {
  const seen = await seenBy(userId);
  if (!seen) return [];

  const projects = await Project.find({
    isDeleted: { $ne: true },
    status: { $ne: "cancelled" },
    ...(onlyProjects && { _id: { $in: onlyProjects } }),
  })
    .select("projectId name")
    .lean();

  const opened = projects.filter((p) => seen.projects?.[String(p._id)]);
  const neverOpened = projects.filter((p) => !seen.projects?.[String(p._id)]);
  const since = [
    ...(neverOpened.length ? [{ project: { $in: neverOpened.map((p) => p._id) }, deliveredAt: { $gt: seen.from } }] : []),
    ...opened.map((p) => ({ project: p._id, deliveredAt: { $gt: seen.projects![String(p._id)] } })),
  ];
  if (since.length === 0) return [];

  // One delivery can be several rows (one per purchase price), so add them up per material.
  const rows = await ProjectSiteLog.aggregate<{
    _id: { project: mongoose.Types.ObjectId; material: mongoose.Types.ObjectId };
    productId: string;
    quantity: number;
    receivedAt: Date;
    material?: { name: string; size?: string; make?: string; unit: string; countedUnit?: string; countedUnitSize?: number };
  }>([
    { $match: { type: "dispatch", deliveryStatus: "delivered", $or: since } },
    {
      $group: {
        _id: { project: "$project", material: "$material" },
        productId: { $first: "$productId" },
        quantity: { $sum: "$quantity" },
        receivedAt: { $max: "$deliveredAt" },
      },
    },
    { $sort: { receivedAt: -1, productId: 1 } },
    { $lookup: { from: "materials", localField: "_id.material", foreignField: "_id", as: "material" } },
    { $set: { material: { $first: "$material" } } },
  ]);

  const byId = new Map(projects.map((p) => [String(p._id), p]));
  const result = new Map<string, ReceivedProject>();
  for (const r of rows) {
    const id = String(r._id.project);
    const project = byId.get(id)!;
    // Rows come newest first, so the first one carries the project's latest date.
    const entry: ReceivedProject = result.get(id) ?? { id, code: project.projectId, name: project.name, receivedAt: r.receivedAt, items: [] };
    entry.items.push({
      materialId: String(r._id.material),
      name: r.material?.name ?? r.productId,
      size: r.material?.size,
      make: r.material?.make,
      unit: r.material?.unit ?? "",
      countedUnit: r.material?.countedUnit,
      countedUnitSize: r.material?.countedUnitSize,
      quantity: r.quantity,
      receivedAt: r.receivedAt,
    });
    result.set(id, entry);
  }
  return [...result.values()];
}

/** The user opened this project: everything received there up to now is no longer new to them. */
export async function markReceivedSeen(userId: string, projectId: string) {
  await ReceivedSeen.updateOne(
    { _id: userId },
    { $max: { [`projects.${projectId}`]: new Date() }, $setOnInsert: { from: firstFrom() } },
    { upsert: true }
  );
}
