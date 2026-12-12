import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Challan } from "@/server/models/challan";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Project } from "@/server/models/project";
import { openChallanForDay, sourceFilter } from "@/server/services/challan";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

const SENT = ["in_transit", "delivered"];

interface DayGroup {
  _id: { project: mongoose.Types.ObjectId; day: string; source: "vendor" | "inventory" };
  lines: number;
  value: number;
}

/**
 * Challans already generated, plus the dispatch days that are ready for one
 * (a project's in-transit / delivered dispatches on a day with no challan yet).
 */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  // Project Managers only see challans/pending days for the projects assigned to them.
  const isPM = user.role === "PROJECT_MANAGER";
  const assignedIds = isPM ? (user.assignedProjects || []).map((p) => new mongoose.Types.ObjectId(p)) : null;

  const [groups, challans] = await Promise.all([
    ProjectSiteLog.aggregate<DayGroup>([
      {
        $match: {
          type: "dispatch",
          deliveryStatus: { $in: SENT },
          project: { $ne: null, ...(assignedIds ? { $in: assignedIds } : {}) },
        },
      },
      {
        $group: {
          _id: { project: "$project", day: { $dateToString: { format: "%Y-%m-%d", date: "$date" } }, source: { $ifNull: ["$source", "inventory"] } },
          lines: { $sum: 1 },
          value: { $sum: "$value" },
        },
      },
    ]),
    Challan.find(assignedIds ? { project: { $in: assignedIds } } : {})
      .populate("project", "projectId name")
      .sort({ createdAt: -1 })
      .limit(300)
      .lean(),
  ]);

  const key = (p: unknown, d: string, s: string) => `${String(p)}|${d}|${s}`;
  const stats = new Map(groups.map((g) => [key(g._id.project, g._id.day, g._id.source), g]));
  const made = new Set(
    challans.map((c) => key((c.project as unknown as { _id: unknown })?._id ?? c.project, c.dispatchDate, c.source ?? "inventory"))
  );

  const pendingGroups = groups
    .filter((g) => !made.has(key(g._id.project, g._id.day, g._id.source)))
    .sort((a, b) => b._id.day.localeCompare(a._id.day))
    .slice(0, 100);
  const projects = await Project.find({ _id: { $in: pendingGroups.map((g) => g._id.project) } })
    .select("projectId name")
    .lean<{ _id: unknown; projectId: string; name: string }[]>();

  return successResponse({
    challans: challans.map((c) => {
      const s = stats.get(key((c.project as unknown as { _id: unknown })?._id ?? c.project, c.dispatchDate, c.source ?? "inventory"));
      return { ...c, lines: s?.lines ?? 0, value: s?.value ?? 0 };
    }),
    pending: pendingGroups.map((g) => ({
      project: projects.find((p) => String(p._id) === String(g._id.project)) ?? null,
      projectId: String(g._id.project),
      date: g._id.day,
      source: g._id.source,
      lines: g.lines,
      value: g.value,
    })),
  });
}

/** Opens the challan for a project's dispatch day, generating it first if it does not exist yet. */
export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.issue")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();
  const date = String(body.date ?? "");
  const source = body.source === "vendor" ? "vendor" : "inventory";
  if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return errorResponse("Invalid dispatch date", "VALIDATION_ERROR", 400);
  if (user.role === "PROJECT_MANAGER" && !(user.assignedProjects || []).some((p) => String(p) === body.project))
    return errorResponse("Project not found", "NOT_FOUND", 404);

  const existing = await Challan.findOne({ project: body.project, dispatchDate: date, source: sourceFilter(source) }).lean();
  if (existing) return successResponse(existing);

  const doc = await openChallanForDay(body.project, date, source, user.id);
  if (!doc)
    return errorResponse("Nothing in transit or delivered for that day, so there is nothing to put on a challan", "NOTHING_TO_SHIP", 400);

  await createAuditLog({
    userId: user.id,
    action: "create",
    module: "challans",
    recordId: doc._id.toString(),
    newValue: { challanNo: doc.challanNo, project: body.project, dispatchDate: date, source },
  });
  return successResponse(doc, 201);
}
