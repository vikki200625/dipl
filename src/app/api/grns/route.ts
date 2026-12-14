import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Grn } from "@/server/models/grn";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Project } from "@/server/models/project";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { grnActivityDays } from "@/server/services/project-grn-excel";
import { nextGrnNo } from "@/server/services/order-no";

interface DayGroup {
  _id: { project: mongoose.Types.ObjectId; day: string };
  lines: number;
  quantity: number;
}

// GRN activity: deliveries in, transfers out ("returned" logs count negative).
const ACTIVITY = {
  project: { $ne: null },
  quantity: { $gt: 0 },
  $or: [
    { type: "dispatch", deliveryStatus: "delivered" },
    { type: "returned" },
  ],
};

/**
 * GRNs already generated, plus the projects that are ready for one
 * (material delivered — or transferred out — on days no GRN covers yet).
 */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const [groups, grns] = await Promise.all([
    ProjectSiteLog.aggregate<DayGroup>([
      { $match: ACTIVITY },
      {
        $group: {
          _id: { project: "$project", day: { $dateToString: { format: "%Y-%m-%d", date: "$date" } } },
          lines: { $sum: 1 },
          quantity: { $sum: { $cond: [{ $eq: ["$type", "returned"] }, { $multiply: ["$quantity", -1] }, "$quantity"] } },
        },
      },
    ]),
    Grn.find().populate("project", "projectId name").sort({ createdAt: -1 }).limit(300).lean(),
  ]);

  const key = (p: unknown, d: string) => `${String(p)}|${d}`;
  const stats = new Map(groups.map((g) => [key(g._id.project, g._id.day), g]));
  const covered = new Set(grns.flatMap((g) => g.days.map((d: string) => key((g.project as unknown as { _id: unknown })?._id ?? g.project, d))));

  // Uncovered days, rolled up per project.
  const pendingByProject = new Map<string, { projectId: string; days: string[]; lines: number; quantity: number }>();
  for (const g of groups) {
    if (covered.has(key(g._id.project, g._id.day))) continue;
    const pid = String(g._id.project);
    const p = pendingByProject.get(pid) ?? { projectId: pid, days: [], lines: 0, quantity: 0 };
    p.days.push(g._id.day);
    p.lines += g.lines;
    p.quantity += g.quantity;
    pendingByProject.set(pid, p);
  }
  const pending = [...pendingByProject.values()];
  const projects = await Project.find({ _id: { $in: pending.map((p) => p.projectId) } })
    .select("projectId name")
    .lean<{ _id: unknown; projectId: string; name: string }[]>();

  return successResponse({
    grns: grns.map((g) => {
      const pid = (g.project as unknown as { _id: unknown })?._id ?? g.project;
      const s = g.days.map((d: string) => stats.get(key(pid, d)));
      return {
        ...g,
        lines: s.reduce((n: number, x: DayGroup | undefined) => n + (x?.lines ?? 0), 0),
        quantity: Math.round(s.reduce((n: number, x: DayGroup | undefined) => n + (x?.quantity ?? 0), 0) * 10000) / 10000,
      };
    }),
    pending: pending
      .map((p) => {
        const days = p.days.sort();
        return {
          ...p,
          project: projects.find((x) => String(x._id) === p.projectId) ?? null,
          days,
          from: days[0],
          to: days[days.length - 1],
        };
      })
      .sort((a, b) => b.to.localeCompare(a.to)),
  });
}

/**
 * Adds every not-yet-covered delivered day to the project's GRN.
 * There is exactly ONE GRN per project: the first generation creates it
 * (sequence 1); later generations append their fresh days to it instead of
 * minting a new GRN per day-batch.
 */
export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();
  if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);

  for (let attempt = 0; attempt < 5; attempt++) {
    const [days, earlier] = await Promise.all([
      grnActivityDays(body.project),
      Grn.find({ project: body.project }).select("grnNo days sequence").lean<{ _id: mongoose.Types.ObjectId; grnNo: string; days: string[]; sequence: number }[]>(),
    ]);
    const covered = new Set(earlier.flatMap((g) => g.days));
    const fresh = days.filter((d) => !covered.has(d));
    if (fresh.length === 0)
      return errorResponse("Everything received by (or transferred out of) this project is already on a GRN", "NOTHING_RECEIVED", 400);

    const survivor = [...earlier].sort((a, b) => a.sequence - b.sequence)[0];
    if (survivor) {
      // Append to the project's single GRN, guarded on the days we just read so
      // a concurrent generation retries instead of dropping its days.
      const union = [...new Set([...survivor.days, ...fresh])].sort();
      const res = await Grn.updateOne({ _id: survivor._id, days: survivor.days }, { $set: { days: union } });
      if (res.modifiedCount !== 1) continue;
      await createAuditLog({
        userId: user.id,
        action: "update",
        module: "grns",
        recordId: survivor._id.toString(),
        newValue: { grnNo: survivor.grnNo, project: body.project, addedDays: fresh, days: union },
      });
      const doc = await Grn.findById(survivor._id).lean();
      return successResponse(doc, 201);
    }

    const grnNo = await nextGrnNo();
    try {
      const doc = await Grn.create({ grnNo, project: body.project, sequence: 1, days: fresh, createdBy: user.id });
      await createAuditLog({
        userId: user.id,
        action: "create",
        module: "grns",
        recordId: doc._id.toString(),
        newValue: { grnNo, project: body.project, sequence: 1, days: fresh },
      });
      return successResponse(doc, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!msg.includes("E11000")) return errorResponse("Could not create the GRN", "CREATE_ERROR", 400);
      // Number or sequence taken by a concurrent request — recompute and try again.
    }
  }
  return errorResponse("Could not allocate a GRN number", "CREATE_ERROR", 409);
}
