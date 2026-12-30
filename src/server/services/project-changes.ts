import mongoose from "mongoose";
import { Employee } from "@/server/models/employee";
import { Material } from "@/server/models/material";
import { Project, type IProject } from "@/server/models/project";
import { ProjectChange, type IProjectChange, type MaterialChangeKind, type OtherChangeKind } from "@/server/models/project-change";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { ReceivedSeen, type IReceivedSeen } from "@/server/models/received-seen";
import { seenBy } from "@/server/services/received-material";
import { seesMoney } from "@/server/services/project-access";
import { qty, shortDate } from "@/lib/format";

type Id = string | mongoose.Types.ObjectId;

/** One material often moves as several rows, one per purchase price. Rows this close together are one change. */
const SAME_CHANGE_MS = 2 * 60_000;

const userRef = (id?: string) => (id && mongoose.isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : null);

/** Notes a change on a project. Never throws: the change itself is already saved and must stand. */
export async function recordChange(c: { project: Id; kind: OtherChangeKind; text: string; userId?: string }) {
  try {
    await ProjectChange.create({ project: c.project, kind: c.kind, text: c.text, user: userRef(c.userId), at: new Date() });
  } catch (err) {
    console.error("Could not note a project change", err);
  }
}

/** Notes material moving on a project. Never throws. */
export async function recordMaterialChange(c: {
  project: Id;
  kind: MaterialChangeKind;
  item: Id;
  quantity: number;
  short?: number;
  /** Given only for items outside the inventory list; otherwise read from it. */
  name?: string;
  note?: string;
  userId?: string;
  byName?: string;
}) {
  try {
    const m = c.name ? null : await Material.findById(c.item).select("name size unit productId").lean<{ name: string; size?: string; unit?: string }>();
    const now = new Date();
    await ProjectChange.updateOne(
      {
        project: c.project,
        kind: c.kind,
        item: c.item,
        user: userRef(c.userId),
        byName: c.byName ?? null,
        note: c.note ?? null,
        at: { $gte: new Date(now.getTime() - SAME_CHANGE_MS) },
      },
      {
        $inc: { quantity: c.quantity, short: c.short ?? 0 },
        $set: { at: now, name: c.name ?? [m?.name ?? "Material", m?.size].filter(Boolean).join(" · "), unit: m?.unit ?? "" },
      },
      { upsert: true }
    );
  } catch (err) {
    console.error("Could not note a project change", err);
  }
}

const DATE_FIELDS = [
  ["startDate", "Start date"],
  ["expectedCompletionDate", "Expected completion"],
  ["actualCompletionDate", "Actual completion"],
] as const;

const day = (d?: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const statusName = (s?: string) => (s ?? "").replace(/_/g, " ");

/** Compares a project before and after an edit and notes its status, dates and Project Manager. Small edits are not noted. */
export async function recordProjectEdit(before: Partial<IProject>, after: Partial<IProject>, userId: string) {
  const project = after._id as mongoose.Types.ObjectId;
  if (before.status !== after.status)
    await recordChange({ project, kind: "status", text: `Status changed from ${statusName(before.status)} to ${statusName(after.status)}`, userId });

  const dates = DATE_FIELDS.filter(([f]) => day(before[f]) !== day(after[f])).map(
    ([f, label]) => `${label} ${after[f] ? `is now ${shortDate(after[f])}` : "removed"}`
  );
  if (dates.length) await recordChange({ project, kind: "dates", text: dates.join(" · "), userId });

  if (String(before.projectManager ?? "") !== String(after.projectManager ?? "")) {
    const manager = after.projectManager
      ? await Employee.findById(after.projectManager).select("name").lean<{ name: string }>().catch(() => null)
      : null;
    await recordChange({
      project,
      kind: "manager",
      text: after.projectManager ? `Project Manager is now ${manager?.name ?? "someone else"}` : "Project Manager removed",
      userId,
    });
  }
}

interface Viewer {
  id: string;
  role: string;
}

/** Costs are money, so a Project Manager is not told about them, not even that one was added. */
const visibleTo = (user: Viewer) => (seesMoney(user) ? {} : { kind: { $ne: "cost" as const } });
const openedAt = (seen: IReceivedSeen, project: Id) => new Date(seen.projects?.[String(project)] ?? seen.from);

/** Changes by other people on these projects since this user last opened each one, newest first. */
async function unseenChanges(user: Viewer, projects: Id[]) {
  const seen = await seenBy(user.id);
  if (!seen || projects.length === 0) return { seen, rows: [] };
  const rows = await ProjectChange.find({
    ...visibleTo(user),
    user: { $ne: userRef(user.id) },
    $or: projects.map((p) => ({ project: p, at: { $gt: openedAt(seen, p) } })),
  })
    .sort({ at: -1 })
    .lean<IProjectChange[]>();
  return { seen, rows };
}

/** "2 items sent, 1 item short, BOQ changed" */
function summarise(rows: IProjectChange[]) {
  const items = (match: (r: IProjectChange) => boolean) => new Set(rows.filter(match).map((r) => String(r.item))).size;
  const count = (n: number, what: string) => (n ? [`${n} ${n === 1 ? "item" : "items"} ${what}`] : []);
  const has = (kind: OtherChangeKind, text: string) => (rows.some((r) => r.kind === kind) ? [text] : []);
  const line = [
    ...count(items((r) => r.kind === "sent"), "sent"),
    ...count(items((r) => r.kind === "received"), "received"),
    ...count(items((r) => (r.short ?? 0) > 0), "short"),
    ...count(items((r) => r.kind === "returned"), "returned"),
    ...count(items((r) => r.kind === "consumed"), "consumed"),
    ...count(items((r) => r.kind === "moved"), "moved out"),
    ...has("transfer", "stock transfer changed"),
    ...has("boq", "BOQ changed"),
    ...has("status", "status changed"),
    ...has("dates", "dates changed"),
    ...has("manager", "Project Manager changed"),
    ...has("cost", "cost added"),
  ].join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

export interface ProjectNews {
  count: number;
  summary: string;
  at: string | Date;
}

/** What is new to this user, project by project. */
export async function newsByProject(user: Viewer, projects: Id[]): Promise<Map<string, ProjectNews>> {
  const { rows } = await unseenChanges(user, projects);
  const grouped = new Map<string, IProjectChange[]>();
  for (const r of rows) grouped.set(String(r.project), [...(grouped.get(String(r.project)) ?? []), r]);
  return new Map([...grouped].map(([id, list]) => [id, { count: list.length, summary: summarise(list), at: list[0].at }]));
}

/**
 * When each project last changed, whoever did it, for putting the latest on top. Projects with
 * nothing noted yet go by their last material movement, or the day they were created.
 */
export async function lastChanged(user: Viewer, projects: Id[]): Promise<Map<string, number>> {
  const ids = projects.map((p) => new mongoose.Types.ObjectId(String(p)));
  type Row = { _id: mongoose.Types.ObjectId; at: Date };
  const [noted, moved, created] = await Promise.all([
    ProjectChange.aggregate<Row>([{ $match: { project: { $in: ids }, ...visibleTo(user) } }, { $group: { _id: "$project", at: { $max: "$at" } } }]),
    ProjectSiteLog.aggregate<Row>([
      { $match: { project: { $in: ids }, type: { $ne: "consumed" }, deliveryStatus: { $ne: "requested" } } },
      { $group: { _id: "$project", at: { $max: "$createdAt" } } },
    ]),
    Project.find({ _id: { $in: ids } }).select("createdAt").lean<{ _id: mongoose.Types.ObjectId; createdAt?: Date }[]>(),
  ]);
  const last = new Map(created.map((p) => [String(p._id), p.createdAt?.getTime() ?? 0]));
  for (const r of moved) last.set(String(r._id), Math.max(last.get(String(r._id)) ?? 0, r.at?.getTime() ?? 0));
  for (const r of noted) last.set(String(r._id), r.at.getTime());
  return last;
}

/** How many projects changed since this user last looked at the projects list. */
export async function changedSinceList(user: Viewer, onlyProjects?: string[]): Promise<number> {
  const projects = await Project.find({
    isDeleted: { $ne: true },
    status: { $ne: "cancelled" },
    ...(onlyProjects && { _id: { $in: onlyProjects } }),
  })
    .select("_id")
    .lean<{ _id: mongoose.Types.ObjectId }[]>();
  const { seen, rows } = await unseenChanges(user, projects.map((p) => p._id));
  const since = seen?.listSeen ? new Date(seen.listSeen) : null;
  return new Set(rows.filter((r) => !since || r.at > since).map((r) => String(r.project))).size;
}

/** The user has the projects list in front of them: the menu number moves onto the project cards. */
export async function markListSeen(userId: string) {
  await seenBy(userId);
  await ReceivedSeen.updateOne({ _id: userId }, { $max: { listSeen: new Date() } });
}

export interface RecentChange {
  id: string;
  text: string;
  by: string;
  at: string | Date;
  isNew: boolean;
}

const VERBS: Record<MaterialChangeKind, string> = { sent: "sent", received: "received", returned: "returned", moved: "moved to another project", consumed: "consumed" };

function sentence(r: IProjectChange) {
  if (r.text) return r.text;
  const amount = (n: number) => qty(n, r.unit);
  return [
    `${r.name}: ${amount(r.quantity ?? 0)} ${VERBS[r.kind as MaterialChangeKind]}`,
    r.note && ` ${r.note}`,
    (r.short ?? 0) > 0 && `, ${amount(r.short!)} short`,
  ]
    .filter(Boolean)
    .join("");
}

const RECENT = 100;

/** The latest changes on one project, newest first, marked where they are new to this user. */
export async function recentChanges(user: Viewer, project: string): Promise<RecentChange[]> {
  const seen = await seenBy(user.id);
  const rows = await ProjectChange.find({ project, ...visibleTo(user) })
    .sort({ at: -1 })
    .limit(RECENT)
    .populate("user", "name")
    .lean<(Omit<IProjectChange, "user"> & { user: { _id: mongoose.Types.ObjectId; name: string } | null })[]>();
  return rows.map((r) => ({
    id: String(r._id),
    text: sentence(r as unknown as IProjectChange),
    by: r.byName ?? r.user?.name ?? "",
    at: r.at,
    isNew: !!seen && String(r.user?._id) !== user.id && r.at > openedAt(seen, project),
  }));
}
