import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { PrimaryOrder } from "@/server/models/primary-order";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { InventoryLog } from "@/server/models/inventory-log";
import { computeEconomics } from "@/server/services/project-economics";
import { listDeleted } from "@/server/services/recycle";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("dashboard.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const todayFilter = { $gte: todayStart, $lte: todayEnd };

  const [
    dispatchesToday,
    dispatchesTodayDetails,
    posRaisedToday,
    posRaisedTodayDetails,
    posDueToday,
    posDueTodayDetails,
    newProjectsToday,
    newProjectsTodayDetails,
    lowStockCount,
    pendingDeliveries,
    totalActiveProjects,
    totalPOValue,
    totalPOs,
    totalPOsValue,
  ] = await Promise.all([
    ProjectSiteLog.countDocuments({ type: "dispatch", date: todayFilter }),
    ProjectSiteLog.find({ type: "dispatch", date: todayFilter })
      .populate("project", "projectId name")
      .populate("material", "name unit")
      .sort({ date: -1 })
      .limit(10)
      .lean(),

    PrimaryOrder.countDocuments({ createdAt: todayFilter }),
    PrimaryOrder.find({ createdAt: todayFilter })
      .populate("vendor", "vendorName")
      .select("orderNo vendor totalAmount status lines")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),

    PrimaryOrder.countDocuments({
      expectedDate: todayFilter,
      status: { $ne: "delivered" },
    }),
    PrimaryOrder.find({
      expectedDate: todayFilter,
      status: { $ne: "delivered" },
    })
      .populate("vendor", "vendorName")
      .populate("project", "projectId name")
      .select("orderNo vendor totalAmount status expectedDate lines project")
      .sort({ expectedDate: 1 })
      .limit(10)
      .lean(),

    Project.countDocuments({ createdAt: todayFilter, isDeleted: { $ne: true } }),
    Project.find({ createdAt: todayFilter, isDeleted: { $ne: true } })
      .select("projectId name status contractValue")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),

    InventoryLog.aggregate([
      {
        $lookup: {
          from: "materials",
          localField: "material",
          foreignField: "_id",
          as: "mat",
        },
      },
      { $unwind: "$mat" },
      { $match: { "mat.minStock": { $gt: 0 }, $expr: { $lt: ["$quantityToDispatch", "$mat.minStock"] } } },
      { $count: "n" },
    ]).then((r) => r[0]?.n ?? 0),

    ProjectSiteLog.countDocuments({ type: "dispatch", deliveryStatus: "in_transit" }),
    Project.countDocuments({ isDeleted: { $ne: true }, status: "active" }),
    PrimaryOrder.aggregate([
      { $match: { createdAt: todayFilter } },
      { $group: { _id: null, total: { $sum: "$totalAmount" } } },
    ]).then((r) => r[0]?.total ?? 0),

    PrimaryOrder.countDocuments({}),
    PrimaryOrder.aggregate([{ $group: { _id: null, total: { $sum: "$totalAmount" } } }]).then((r) => r[0]?.total ?? 0),
  ]);

  // ── Portfolio analytics ──
  const deletions = await listDeleted();
  const { economics } = await computeEconomics({ status: { $ne: "cancelled" } });
  const sum = (k: "contractValue" | "earned" | "materialConsumed" | "labour" | "other" | "totalCost" | "contribution" | "atSite") =>
    economics.reduce((s, e) => s + e[k], 0);
  const materialConsumed = sum("materialConsumed");
  const nonBillableCost = economics.reduce((s, e) => s + e.nonBillableCost, 0);
  const earned = sum("earned");
  const contribution = sum("contribution");
  const labour = sum("labour");
  const other = sum("other");

  const windowStart = new Date(todayStart);
  windowStart.setDate(windowStart.getDate() - 29);
  const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const [dispatchTrend, poTrend, arrivalTrend] = await Promise.all([
    ProjectSiteLog.aggregate<{ _id: string; count: number; value: number }>([
      { $match: { type: "dispatch", date: { $gte: windowStart, $lte: todayEnd } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$date" } }, count: { $sum: 1 }, value: { $sum: "$value" } } },
    ]),
    PrimaryOrder.aggregate<{ _id: string; count: number; value: number }>([
      { $match: { createdAt: { $gte: windowStart, $lte: todayEnd } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 }, value: { $sum: "$totalAmount" } } },
    ]),
    ProjectSiteLog.aggregate<{ _id: string; count: number }>([
      { $match: { type: "dispatch", deliveryStatus: "delivered", deliveredAt: { $gte: windowStart, $lte: todayEnd } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$deliveredAt" } }, count: { $sum: 1 } } },
    ]),
  ]);

  const byDay = <T extends { _id: string }>(rows: T[]) => new Map(rows.map((r) => [r._id, r]));
  const dispatchByDay = byDay(dispatchTrend);
  const poByDay = byDay(poTrend);
  const arrivalByDay = byDay(arrivalTrend);

  const trend30 = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(todayStart);
    d.setDate(d.getDate() - (29 - i));
    const key = dayKey(d);
    const disp = dispatchByDay.get(key);
    const po = poByDay.get(key);
    return {
      date: key,
      dispatches: disp?.count ?? 0,
      dispatchValue: disp?.value ?? 0,
      pos: po?.count ?? 0,
      poValue: po?.value ?? 0,
      arrivals: arrivalByDay.get(key)?.count ?? 0,
    };
  });

  const topProjects = [...economics]
    .sort((a, b) => b.earned - a.earned)
    .slice(0, 5)
    .map((e) => ({
      id: e.id,
      code: e.code,
      name: e.name,
      progress: e.progress,
      contractValue: e.contractValue,
      earned: e.earned,
      totalCost: e.totalCost,
      contribution: e.contribution,
      margin: e.margin,
      variance: e.boq.materialVariance,
    }));

  return successResponse({
    deletions,
    deletionCount: deletions.length,
    today: {
      dispatches: dispatchesToday,
      dispatchDetails: dispatchesTodayDetails,
      posRaised: posRaisedToday,
      posRaisedDetails: posRaisedTodayDetails,
      posDueToday: posDueToday,
      posDueDetails: posDueTodayDetails,
      newProjects: newProjectsToday,
      newProjectDetails: newProjectsTodayDetails,
      lowStock: lowStockCount,
      pendingDeliveries,
      activeProjects: totalActiveProjects,
      poValueToday: totalPOValue,
      totalPOs,
      totalPOsValue,
    },
    analytics: {
      financial: {
        contractValue: sum("contractValue"),
        earned,
        materialBillable: materialConsumed - nonBillableCost,
        nonBillableCost,
        labour,
        other,
        totalCost: sum("totalCost"),
        contribution,
        margin: earned > 0 ? contribution / earned : null,
        atSite: sum("atSite"),
        activeProjects: economics.filter((e) => e.status === "active").length,
        onHold: economics.filter((e) => e.status === "on_hold" || e.status === "delayed").length,
      },
      costSplit: [
        { name: "Billable material", value: Math.max(0, materialConsumed - nonBillableCost) },
        { name: "DIPL non-billable", value: nonBillableCost },
        { name: "Labour", value: labour },
        { name: "Other", value: other },
      ],
      trend30,
      topProjects,
    },
  });
}
