import { AuditLog } from "@/server/models/audit-log";
import { PrimaryOrder } from "@/server/models/primary-order";
import { DeliveryReceipt } from "@/server/models/delivery-receipt";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Project } from "@/server/models/project";
import { InventoryLog } from "@/server/models/inventory-log";
import { Material } from "@/server/models/material";
import { WhatsAppMessage } from "@/server/models/whatsapp-message";
import { listDeleted } from "@/server/services/recycle";

/** Human label for an audit-log module, for the activity feed. */
const MODULE_LABELS: Record<string, string> = {
  primary_orders: "Purchase order",
  purchase_orders: "Purchase order",
  project_site_logs: "Site dispatch",
  materials: "Material",
  invoices: "Invoice",
  vendors: "Vendor",
  users: "User",
  tasks: "Task",
  site_visits: "Site visit",
  sites: "Site",
  service_requests: "Service request",
  roles: "Role",
  projects: "Project",
  products: "Product",
  employees: "Employee",
  customers: "Customer",
  challans: "Challan",
  categories: "Category",
  project_materials: "Project material",
  project_costs: "Project cost",
  material_shortages: "Material shortage",
  inventory: "DIPL Godown",
  grns: "GRN",
  bundles: "Bundle",
  boq: "BOQ item",
  warehouses: "Warehouse",
};

const NAME_KEYS = ["orderNo", "invoiceNo", "challanNo", "grnNo", "serviceId", "name", "title", "vendorName", "projectId"];

function nameFrom(v: Record<string, unknown> | undefined): string {
  if (!v) return "";
  for (const k of NAME_KEYS) {
    const val = v[k];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

interface AuditEntryLean {
  _id: unknown;
  user?: { name?: string } | null;
  action: string;
  module: string;
  createdAt: Date;
  previousValue?: Record<string, unknown>;
  newValue?: Record<string, unknown>;
}

function describeAuditEntry(l: AuditEntryLean) {
  const label = MODULE_LABELS[l.module] ?? l.module;
  const subject = nameFrom(l.newValue) || nameFrom(l.previousValue);
  const actor = l.user?.name || "Someone";
  const verb =
    l.action === "create"
      ? "created"
      : l.action === "delete"
        ? "deleted"
        : l.action === "adjust"
          ? "adjusted"
          : l.action === "restore"
            ? "restored"
            : l.action === "status_change"
              ? "changed the status of"
              : l.action === "post"
                ? "posted"
                : "updated";
  return {
    id: String(l._id),
    module: l.module,
    moduleLabel: label,
    action: l.action,
    actor,
    text: `${actor} ${verb} ${label.toLowerCase()}${subject ? ` ${subject}` : ""}`,
    date: new Date(l.createdAt).toISOString(),
  };
}

/**
 * Automatic 24-hour activity digest for the CEO: every real event the portal
 * recorded in the last day, pulled live from the data — never hand-written.
 * Shared by the on-screen report and its export, so both show exactly the same figures.
 */
export async function getCeoReportData() {
  const now = new Date();
  const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const win = { $gte: windowStart, $lte: now };

  const [
    auditEntries,
    auditByModuleAction,
    posRaised,
    poValueRaisedAgg,
    receipts,
    invoicesCaptured,
    invoicesValueAgg,
    dispatchesSent,
    deliveredEntries,
    shortDeliveries,
    newMaterials,
    stockAdjustments,
    newProjects,
    whatsappOut,
    whatsappIn,
    whatsappFailed,
    lowStockCount,
    pendingDeliveries,
    outstandingShortfalls,
    deletedAll,
  ] = await Promise.all([
    // No cap: the export must carry every event in the window, not a preview slice.
    AuditLog.find({ createdAt: win }).populate("user", "name").sort({ createdAt: -1 }).lean<AuditEntryLean[]>(),
    AuditLog.aggregate<{ _id: { module: string; action: string }; count: number }>([
      { $match: { createdAt: win } },
      { $group: { _id: { module: "$module", action: "$action" }, count: { $sum: 1 } } },
    ]),

    PrimaryOrder.find({ createdAt: win })
      .populate("vendor", "vendorName")
      .select("orderNo vendor totalAmount destination status")
      .sort({ createdAt: -1 })
      .lean(),
    PrimaryOrder.aggregate([{ $match: { createdAt: win } }, { $group: { _id: null, total: { $sum: "$totalAmount" } } }]),

    DeliveryReceipt.find({ createdAt: win })
      .populate({ path: "primaryOrder", select: "orderNo vendor", populate: { path: "vendor", select: "vendorName" } })
      .select("primaryOrder challanNumber receivedBy receivedAt lines")
      .sort({ createdAt: -1 })
      .lean(),

    VendorInvoice.find({ createdAt: win })
      .populate("vendor", "vendorName")
      .select("invoiceNo vendor total")
      .sort({ createdAt: -1 })
      .lean(),
    VendorInvoice.aggregate([{ $match: { createdAt: win } }, { $group: { _id: null, total: { $sum: "$total" } } }]),

    ProjectSiteLog.countDocuments({ type: "dispatch", date: win, deliveryStatus: { $ne: "requested" } }),

    ProjectSiteLog.find({ type: "dispatch", deliveryStatus: "delivered", deliveredAt: win })
      .populate("project", "projectId name")
      .populate("material", "name size unit")
      .select("project material quantity deliveredAt note")
      .sort({ deliveredAt: -1 })
      .lean(),
    ProjectSiteLog.find({ type: "dispatch", deliveredAt: win, note: { $regex: "^Short delivery:" } })
      .populate("project", "projectId name")
      .populate("material", "name size unit")
      .select("project material quantity note deliveredAt")
      .sort({ deliveredAt: -1 })
      .lean(),

    AuditLog.countDocuments({ module: "materials", action: "create", createdAt: win }),
    AuditLog.countDocuments({ module: "materials", action: "adjust", createdAt: win }),

    Project.find({ createdAt: win, isDeleted: { $ne: true } }).select("projectId name status contractValue").sort({ createdAt: -1 }).lean(),

    WhatsAppMessage.countDocuments({ direction: "out", createdAt: win, status: { $ne: "failed" } }),
    WhatsAppMessage.countDocuments({ direction: "in", createdAt: win }),
    WhatsAppMessage.countDocuments({ direction: "out", createdAt: win, status: "failed" }),

    InventoryLog.aggregate([
      { $lookup: { from: "materials", localField: "material", foreignField: "_id", as: "mat" } },
      { $unwind: "$mat" },
      { $match: { "mat.minStock": { $gt: 0 }, $expr: { $lt: ["$quantityToDispatch", "$mat.minStock"] } } },
      { $count: "n" },
    ]).then((r) => r[0]?.n ?? 0),
    ProjectSiteLog.countDocuments({ type: "dispatch", deliveryStatus: "in_transit" }),
    ProjectSiteLog.countDocuments({ type: "dispatch", deliveryStatus: "in_transit", shortfall: true }),

    listDeleted(),
  ]);

  const poValueRaised = poValueRaisedAgg[0]?.total ?? 0;
  const invoicesValue = invoicesValueAgg[0]?.total ?? 0;
  const deletedInWindow = deletedAll.filter((d) => new Date(d.deletedAt) >= windowStart);

  // Resolve material names for the materials-created/adjusted trail, same as the main CEO dashboard.
  const materialLogs = await AuditLog.find({ module: "materials", action: { $in: ["create", "adjust"] }, createdAt: win })
    .populate("user", "name")
    .sort({ createdAt: -1 })
    .lean();
  const materialIds = materialLogs.map((l) => l.recordId).filter((id): id is NonNullable<typeof id> => Boolean(id));
  const materialDocs = await Material.find({ _id: { $in: materialIds } }).select("name productId size unit").lean();
  const materialById = new Map(materialDocs.map((m) => [String(m._id), m]));
  const materialTrail = materialLogs.map((l) => {
    const v = (l.newValue ?? {}) as Record<string, unknown>;
    const mat = l.recordId ? materialById.get(String(l.recordId)) : undefined;
    const actor = l.user as { name?: string } | null | undefined;
    return {
      id: String(l._id),
      name: [String(mat?.name ?? v.name ?? "—"), String(mat?.size ?? v.size ?? "").trim()].filter(Boolean).join(" · "),
      action: l.action as "create" | "adjust",
      quantity: l.action === "adjust" && Number.isFinite(Number(v.quantity)) ? Number(v.quantity) : null,
      by: actor?.name || "—",
      date: new Date(l.createdAt).toISOString(),
    };
  });

  const activity = auditEntries.map(describeAuditEntry);

  const byModule: Record<string, { module: string; moduleLabel: string; count: number; actions: Record<string, number> }> = {};
  for (const row of auditByModuleAction) {
    const mod = row._id.module;
    byModule[mod] ??= { module: mod, moduleLabel: MODULE_LABELS[mod] ?? mod, count: 0, actions: {} };
    byModule[mod].count += row.count;
    byModule[mod].actions[row._id.action] = row.count;
  }
  const activityByArea = Object.values(byModule).sort((a, b) => b.count - a.count);
  const totalActions = auditByModuleAction.reduce((s, r) => s + r.count, 0);

  const receiptsOut = receipts.map((r) => {
    const po = r.primaryOrder as unknown as { orderNo?: string; vendor?: { vendorName?: string } } | null;
    return {
      id: String(r._id),
      orderNo: po?.orderNo ?? "—",
      vendorName: po?.vendor?.vendorName ?? "—",
      challanNumber: r.challanNumber ?? "",
      receivedBy: r.receivedBy ?? "",
      receivedAt: r.receivedAt ? new Date(r.receivedAt).toISOString() : null,
      items: (r.lines ?? []).length,
    };
  });

  const posOut = posRaised.map((o) => ({
    id: String(o._id),
    orderNo: o.orderNo,
    vendorName: (o.vendor as unknown as { vendorName?: string } | null)?.vendorName ?? "—",
    totalAmount: o.totalAmount,
    destination: o.destination,
    status: o.status,
  }));

  const invoicesOut = invoicesCaptured.map((i) => ({
    id: String(i._id),
    invoiceNo: i.invoiceNo,
    vendorName: (i.vendor as unknown as { vendorName?: string } | null)?.vendorName ?? "—",
    total: i.total,
  }));

  const deliveredOut = deliveredEntries.map((e) => ({
    id: String(e._id),
    projectName: (e.project as unknown as { projectId?: string; name?: string } | null)?.name ?? "—",
    projectCode: (e.project as unknown as { projectId?: string } | null)?.projectId ?? "—",
    materialName: (() => {
      const m = e.material as unknown as { name?: string; size?: string } | null;
      return m?.name ? [m.name, m.size?.trim()].filter(Boolean).join(" · ") : "—";
    })(),
    unit: (e.material as unknown as { unit?: string } | null)?.unit ?? "",
    quantity: e.quantity,
    deliveredAt: e.deliveredAt ? new Date(e.deliveredAt).toISOString() : null,
  }));

  const shortDeliveriesOut = shortDeliveries.map((e) => ({
    id: String(e._id),
    projectName: (e.project as unknown as { projectId?: string; name?: string } | null)?.name ?? "—",
    projectCode: (e.project as unknown as { projectId?: string } | null)?.projectId ?? "—",
    materialName: (() => {
      const m = e.material as unknown as { name?: string; size?: string } | null;
      return m?.name ? [m.name, m.size?.trim()].filter(Boolean).join(" · ") : "—";
    })(),
    unit: (e.material as unknown as { unit?: string } | null)?.unit ?? "",
    note: e.note ?? "",
    deliveredAt: e.deliveredAt ? new Date(e.deliveredAt).toISOString() : null,
  }));

  const newProjectsOut = newProjects.map((p) => ({
    id: String(p._id),
    projectId: p.projectId,
    name: p.name,
    status: p.status,
    contractValue: p.contractValue,
  }));

  return {
    windowStart: windowStart.toISOString(),
    generatedAt: now.toISOString(),
    totalActions,
    procurement: {
      posRaised: posOut,
      posRaisedCount: posOut.length,
      poValueRaised,
      receipts: receiptsOut,
      receiptsCount: receiptsOut.length,
      invoicesCaptured: invoicesOut,
      invoicesCount: invoicesOut.length,
      invoicesValue,
    },
    dispatch: {
      sentCount: dispatchesSent,
      deliveredCount: deliveredOut.length,
      delivered: deliveredOut,
      shortDeliveries: shortDeliveriesOut,
      shortDeliveriesCount: shortDeliveriesOut.length,
      pendingDeliveries,
      outstandingShortfalls,
    },
    inventory: {
      newMaterials,
      stockAdjustments,
      trail: materialTrail,
      lowStockCount,
    },
    projects: {
      newProjects: newProjectsOut,
      newProjectsCount: newProjectsOut.length,
    },
    whatsapp: {
      sent: whatsappOut,
      received: whatsappIn,
      failed: whatsappFailed,
    },
    deletions: {
      count: deletedInWindow.length,
      items: deletedInWindow,
    },
    activityByArea,
    activity,
  };
}

export type CeoReportData = Awaited<ReturnType<typeof getCeoReportData>>;
