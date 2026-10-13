import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Challan } from "@/server/models/challan";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Project } from "@/server/models/project";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

const SENT = ["in_transit", "delivered"];

interface DayGroup {
  _id: { project: mongoose.Types.ObjectId; day: string };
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

  const [groups, challans] = await Promise.all([
    ProjectSiteLog.aggregate<DayGroup>([
      { $match: { type: "dispatch", deliveryStatus: { $in: SENT }, project: { $ne: null } } },
      {
        $group: {
          _id: { project: "$project", day: { $dateToString: { format: "%Y-%m-%d", date: "$date" } } },
          lines: { $sum: 1 },
          value: { $sum: "$value" },
        },
      },
    ]),
    Challan.find().populate("project", "projectId name").sort({ createdAt: -1 }).limit(300).lean(),
  ]);

  const key = (p: unknown, d: string) => `${String(p)}|${d}`;
  const stats = new Map(groups.map((g) => [key(g._id.project, g._id.day), g]));
  const made = new Set(challans.map((c) => key((c.project as unknown as { _id: unknown })?._id ?? c.project, c.dispatchDate)));

  const pendingGroups = groups.filter((g) => !made.has(key(g._id.project, g._id.day))).sort((a, b) => b._id.day.localeCompare(a._id.day)).slice(0, 100);
  const projects = await Project.find({ _id: { $in: pendingGroups.map((g) => g._id.project) } })
    .select("projectId name")
    .lean<{ _id: unknown; projectId: string; name: string }[]>();

  return successResponse({
    challans: challans.map((c) => {
      const s = stats.get(key((c.project as unknown as { _id: unknown })?._id ?? c.project, c.dispatchDate));
      return { ...c, lines: s?.lines ?? 0, value: s?.value ?? 0 };
    }),
    pending: pendingGroups.map((g) => ({
      project: projects.find((p) => String(p._id) === String(g._id.project)) ?? null,
      projectId: String(g._id.project),
      date: g._id.day,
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
  if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return errorResponse("Invalid dispatch date", "VALIDATION_ERROR", 400);

  const existing = await Challan.findOne({ project: body.project, dispatchDate: date }).lean();
  if (existing) return successResponse(existing);

  const start = new Date(`${date}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const eligible = await ProjectSiteLog.countDocuments({
    type: "dispatch",
    project: body.project,
    deliveryStatus: { $in: SENT },
    date: { $gte: start, $lt: end },
  });
  if (eligible === 0)
    return errorResponse("Nothing in transit or delivered for that day, so there is nothing to put on a challan", "NOTHING_TO_SHIP", 400);

  const count = await Challan.countDocuments();
  for (let attempt = 0; attempt < 5; attempt++) {
    const challanNo = `CH-${String(count + 1 + attempt).padStart(4, "0")}`;
    try {
      const doc = await Challan.create({
        challanNo,
        project: body.project,
        dispatchDate: date,
        placeOfSupply: "Maharashtra",
        createdBy: user.id,
      });
      await createAuditLog({
        userId: user.id,
        action: "create",
        module: "challans",
        recordId: doc._id.toString(),
        newValue: { challanNo, project: body.project, dispatchDate: date },
      });
      return successResponse(doc, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!msg.includes("E11000")) return errorResponse("Could not create the challan", "CREATE_ERROR", 400);
      // Another request just made this day's challan — hand that one back.
      const again = await Challan.findOne({ project: body.project, dispatchDate: date }).lean();
      if (again) return successResponse(again);
    }
  }
  return errorResponse("Could not allocate a challan number", "CREATE_ERROR", 409);
}
