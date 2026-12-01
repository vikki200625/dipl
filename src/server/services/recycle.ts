import mongoose from "mongoose";
import { Project } from "@/server/models/project";
import { PrimaryOrder } from "@/server/models/primary-order";
import { Site } from "@/server/models/site";
import { createAuditLog } from "@/lib/audit";

export const RETENTION_DAYS = 30;

export interface Actor {
  id: string;
  name?: string | null;
  role?: string;
  permissions: string[];
}

export function canManageDeletes(user: Actor) {
  return user.role === "ADMIN" || user.role === "TEAM";
}

const cutoff = () => new Date(Date.now() - RETENTION_DAYS * 86_400_000);

export type DeletedKind = "project" | "purchase_order";

export interface DeletedRow {
  id: string;
  type: DeletedKind;
  code: string;
  label: string;
  deletedAt: string;
  deletedBy: string;
  approvedBy: string;
  daysLeft: number;
}

async function deletedProjects(): Promise<DeletedRow[]> {
  const rows = await Project.find({ isDeleted: true, deletedAt: { $gte: cutoff() } })
    .select("projectId name deletedAt deletedByName deleteApprovedBy")
    .sort({ deletedAt: -1 })
    .lean<{ _id: mongoose.Types.ObjectId; projectId: string; name: string; deletedAt: Date; deletedByName?: string; deleteApprovedBy?: string }[]>();
  return rows.map((r) => ({
    id: String(r._id),
    type: "project",
    code: r.projectId,
    label: r.name,
    deletedAt: new Date(r.deletedAt).toISOString(),
    deletedBy: r.deletedByName ?? "—",
    approvedBy: r.deleteApprovedBy ?? "—",
    daysLeft: Math.max(0, RETENTION_DAYS - Math.floor((Date.now() - new Date(r.deletedAt).getTime()) / 86_400_000)),
  }));
}

async function deletedOrders(): Promise<DeletedRow[]> {
  const rows = await PrimaryOrder.find({ isDeleted: true, deletedAt: { $gte: cutoff() } })
    .select("orderNo totalAmount deletedAt deletedByName deleteApprovedBy")
    .sort({ deletedAt: -1 })
    .lean<{ _id: mongoose.Types.ObjectId; orderNo: string; totalAmount: number; deletedAt: Date; deletedByName?: string; deleteApprovedBy?: string }[]>();
  return rows.map((r) => ({
    id: String(r._id),
    type: "purchase_order",
    code: r.orderNo,
    label: `Purchase order ${r.orderNo}`,
    deletedAt: new Date(r.deletedAt).toISOString(),
    deletedBy: r.deletedByName ?? "—",
    approvedBy: r.deleteApprovedBy ?? "—",
    daysLeft: Math.max(0, RETENTION_DAYS - Math.floor((Date.now() - new Date(r.deletedAt).getTime()) / 86_400_000)),
  }));
}

/** Everything currently inside the 30-day recycle window, newest first. */
export async function listDeleted(): Promise<DeletedRow[]> {
  const [projects, orders] = await Promise.all([deletedProjects(), deletedOrders()]);
  return [...projects, ...orders].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

export async function softDelete(
  type: DeletedKind,
  id: string,
  actor: Actor,
  approvedBy: string
) {
  const model = type === "project" ? Project : PrimaryOrder;
  const moduleName = type === "project" ? "projects" : "purchase_orders";
  const now = new Date();
  const doc = await model.findOneAndUpdate(
    { _id: id, isDeleted: { $ne: true } },
    {
      $set: {
        isDeleted: true,
        deletedAt: now,
        deletedBy: mongoose.isValidObjectId(actor.id) ? new mongoose.Types.ObjectId(actor.id) : undefined,
        deletedByName: actor.name ?? "Unknown user",
        deleteApprovedBy: approvedBy,
      },
    },
    { new: true }
  ).lean<{ _id: mongoose.Types.ObjectId; name?: string; orderNo?: string }>();
  if (!doc) return null;

  // Cascade to sites — otherwise a deleted project's sites stay fully listed and
  // editable everywhere (none of the site routes check the parent project's isDeleted).
  if (type === "project") {
    await Site.updateMany({ project: doc._id, isDeleted: { $ne: true } }, { $set: { isDeleted: true } });
  }

  await createAuditLog({
    userId: actor.id,
    action: "delete",
    module: moduleName,
    recordId: String(doc._id),
    newValue: {
      label: doc.name ?? doc.orderNo ?? String(doc._id),
      approvedBy,
      deletedByName: actor.name ?? "Unknown user",
      deletedAt: now.toISOString(),
    },
  });
  return doc;
}

export async function restoreDeleted(type: DeletedKind, id: string, actor: Actor) {
  const model = type === "project" ? Project : PrimaryOrder;
  const moduleName = type === "project" ? "projects" : "purchase_orders";
  const doc = await model.findOneAndUpdate(
    { _id: id, isDeleted: true, deletedAt: { $gte: cutoff() } },
    {
      $set: { isDeleted: false },
      $unset: { deletedAt: 1, deletedBy: 1, deletedByName: 1, deleteApprovedBy: 1 },
    },
    { new: true }
  ).lean<{ _id: mongoose.Types.ObjectId; name?: string; orderNo?: string }>();
  if (!doc) return null;

  // Sites have no delete endpoint of their own — the only way one is ever isDeleted
  // is this project's cascade above, so it's always correct to bring them all back.
  if (type === "project") {
    await Site.updateMany({ project: doc._id, isDeleted: true }, { $set: { isDeleted: false } });
  }

  await createAuditLog({
    userId: actor.id,
    action: "restore",
    module: moduleName,
    recordId: String(doc._id),
    newValue: { label: doc.name ?? doc.orderNo ?? String(doc._id), restoredByName: actor.name ?? "Unknown user" },
  });
  return doc;
}
