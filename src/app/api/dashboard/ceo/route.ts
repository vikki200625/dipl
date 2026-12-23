import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { PrimaryOrder } from "@/server/models/primary-order";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { InventoryLog } from "@/server/models/inventory-log";
import { AuditLog } from "@/server/models/audit-log";
import { Material } from "@/server/models/material";
import { computeEconomics } from "@/server/services/project-economics";
import { canManageDeletes, listDeleted } from "@/server/services/recycle";
import { DeliveryIssue } from "@/server/models/delivery-issue";
import { MaterialShortage } from "@/server/models/material-shortage";
import { billStatusFor } from "@/server/services/bill-status";
import { boqUsage } from "@/server/services/boq-overrun";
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
  const windowStart = new Date(todayStart);
  windowStart.setDate(windowStart.getDate() - 29);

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
    newMaterialsToday,
    stockReturnsToday,
    newMaterials30d,
    stockReturns30d,
    materialLogs,
  ] = await Promise.all([
    ProjectSiteLog.countDocuments({ type: "dispatch", date: todayFilter }),
    ProjectSiteLog.find({ type: "dispatch", date: todayFilter })
      .populate("project", "projectId name")
      .populate("material", "name size unit")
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

    // Issued orders only — drafts and soft-deleted POs are not part of the lifetime figure.
    PrimaryOrder.countDocuments({ isDeleted: { $ne: true }, status: { $in: ["placed", "partial", "delivered"] } }),
    PrimaryOrder.aggregate([
      { $match: { isDeleted: { $ne: true }, status: { $in: ["placed", "partial", "delivered"] } } },
      {
        $group: {
          _id: null,
          total: {
            $sum: {
              $multiply: [
                { $add: ["$totalAmount", { $ifNull: ["$freight", 0] }] },
                { $add: [1, { $divide: [{ $ifNull: ["$gstPercent", 18] }, 100] }] },
              ],
            },
          },
        },
      },
    ]).then((r) => r[0]?.total ?? 0),

    // Material additions: new catalogue entries and stock added back to existing ones.
    AuditLog.countDocuments({ module: "materials", action: "create", createdAt: todayFilter }),
    AuditLog.countDocuments({ module: "materials", action: "adjust", createdAt: todayFilter }),
    AuditLog.countDocuments({ module: "materials", action: "create", createdAt: { $gte: windowStart, $lte: todayEnd } }),
    AuditLog.countDocuments({ module: "materials", action: "adjust", createdAt: { $gte: windowStart, $lte: todayEnd } }),
    AuditLog.find({ module: "materials", action: { $in: ["create", "adjust"] } })
      .populate("user", "name")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
  ]);

  // ── Portfolio analytics ──
  const deletions = user.permissions.includes("recycle.view") && canManageDeletes(user) ? await listDeleted() : [];
  const { economics } = await computeEconomics({ status: { $ne: "cancelled" } });
  const sum = (k: "contractValue" | "earned" | "materialConsumed" | "labour" | "other" | "totalCost" | "contribution" | "atSite") =>
    economics.reduce((s, e) => s + e[k], 0);
  const materialConsumed = sum("materialConsumed");
  const nonBillableCost = economics.reduce((s, e) => s + e.nonBillableCost, 0);
  const earned = sum("earned");
  const contribution = sum("contribution");
  const labour = sum("labour");
  const other = sum("other");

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

  // Resolve the material behind each audit entry so the trail shows a readable
  // description, not just an ObjectId (new entries also carry their own values).
  const materialIds = materialLogs
    .map((l) => l.recordId)
    .filter((id): id is NonNullable<typeof id> => Boolean(id));
  const materialDocs = await Material.find({ _id: { $in: materialIds } })
    .select("name productId size make unit")
    .lean();
  const materialById = new Map(materialDocs.map((m) => [String(m._id), m]));
  const asText = (v: unknown) => (v == null ? "" : String(v));
  const materialTrail = materialLogs.map((l) => {
    const v = (l.newValue ?? {}) as Record<string, unknown>;
    const mat = l.recordId ? materialById.get(String(l.recordId)) : undefined;
    const name = asText(mat?.name ?? v.name);
    const size = asText(mat?.size ?? v.size);
    const quantity = Number(v.quantity);
    const actor = l.user as { name?: string } | null | undefined;
    return {
      id: String(l._id),
      code: asText(v.material ?? v.productId ?? mat?.productId) || "—",
      description: [name, size].filter(Boolean).join(" · ") || "—",
      action: l.action,
      quantity: l.action === "adjust" && Number.isFinite(quantity) ? quantity : null,
      by: actor?.name || "—",
      reason:
        l.action === "adjust"
          ? v.reason === "project_return" ? "Project return" : "Other"
          : "New material",
      detail: asText(v.note) || asText(v.project) || "—",
      date: new Date(l.createdAt).toISOString(),
    };
  });

  // Issues reported from site over the WhatsApp bot ("Report an issue" on a delivery message), per project.
  const [openIssues, issuesToday, issueDetails, openShortages, billOrders] = await Promise.all([
    DeliveryIssue.countDocuments({ status: "open" }),
    DeliveryIssue.countDocuments({ createdAt: todayFilter }),
    DeliveryIssue.find({ status: "open" })
      .select("-photo")
      .populate("project", "projectId name")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
    MaterialShortage.countDocuments({ status: "open" }),
    PrimaryOrder.find({ isDeleted: { $ne: true }, status: { $in: ["partial", "delivered"] } })
      .select("lines")
      .lean<{ _id: unknown; lines?: { lineId?: string; quantity?: number; receivedQty?: number }[] }[]>(),
  ]);
  const issueProjects = new Set(
    (await DeliveryIssue.distinct("project", { status: "open" })).map((id: unknown) => String(id))
  ).size;
  const billsPending = [...(await billStatusFor(billOrders)).values()].filter((b) => b.pending).length;

  // Projects where an item has been asked for beyond its expected (BOQ) quantity.
  const overItems = [...(await boqUsage()).values()].filter((u) => u.asked > u.planned);
  const overProjectDocs = overItems.length
    ? await Project.find({ _id: { $in: [...new Set(overItems.map((u) => u.projectId))] }, isDeleted: { $ne: true } })
        .select("projectId name")
        .lean<{ _id: unknown; projectId: string; name: string }[]>()
    : [];
  const overBoq = overProjectDocs
    .map((p) => {
      const items = overItems
        .filter((u) => u.projectId === String(p._id))
        .map((u) => ({ name: u.name, size: u.size, unit: u.unit, planned: u.planned, asked: u.asked, over: Math.round((u.asked - u.planned) * 10000) / 10000 }))
        .sort((a, b) => b.over / b.planned - a.over / a.planned);
      return { id: String(p._id), projectId: p.projectId, name: p.name, items };
    })
    .sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));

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
      openIssues,
      issuesToday,
      issueProjects,
      issueDetails,
      openShortages,
      billsPending,
      overBoq,
    },
    inventory: {
      addedToday: newMaterialsToday + stockReturnsToday,
      newMaterialsToday,
      returnsToday: stockReturnsToday,
      added30Days: newMaterials30d + stockReturns30d,
      trail: materialTrail,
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
