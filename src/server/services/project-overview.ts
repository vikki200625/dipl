import mongoose from "mongoose";
import { Project } from "@/server/models/project";
import { BoqItem } from "@/server/models/boq-item";
import { ProjectCost } from "@/server/models/project-cost";
import { StockTransaction } from "@/server/models/stock-transaction";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Challan } from "@/server/models/challan";
import { Site } from "@/server/models/site";
import { Task } from "@/server/models/task";
import { computeEconomics, SITE_MOVES } from "@/server/services/project-economics";

/**
 * Everything the project detail page (and its PDF/Excel export) shows for one project.
 * Pulled into one place so the on-screen overview and the downloaded report can never drift apart.
 *
 * `fullHistory` widens the movements fetch from the on-screen "recent 20" to the whole
 * project's history, so the downloaded report can bifurcate materials day-wise without
 * missing anything older than the last 20 movements.
 */
const SENT_DISPATCH = ["in_transit", "delivered"] as const;

/** Row identity shared with computeEconomics' materialKey: catalogue code + billing nature.
    Explicit billingType wins; legacy rows without it fall back to `complimentary`
    (same precedence as computeEconomics). */
const materialRankKey = (sku: string, billingType?: string, complimentary?: boolean) =>
  `${sku}|${billingType ? (billingType === "non-billable" ? "non-billable" : "billable") : complimentary ? "non-billable" : "billable"}`;

/**
 * Rank each material+billing row by where it first appears in the project's
 * challan sequence: oldest challan first (dispatchDate, then challanNo), lines
 * in the order they were dispatched within the challan (date, then _id — the
 * same order the challan document itself lists them). Materials that were
 * dispatched but never got a challan keep chronological order after the
 * challan-backed ones; materials with no dispatch at all (planned-only) get no
 * rank and keep their existing relative order at the tail.
 */
async function challanSequenceRanks(oid: mongoose.Types.ObjectId) {
  const [challans, logs] = await Promise.all([
    Challan.find({ project: oid })
      .select("challanNo dispatchDate source stockTransferNo")
      .sort({ dispatchDate: 1, challanNo: 1 })
      .lean(),
    ProjectSiteLog.find({ project: oid, type: "dispatch", deliveryStatus: { $in: SENT_DISPATCH } })
      .select("productId billingType complimentary source stockTransferNo date")
      .sort({ date: 1, _id: 1 })
      .lean(),
  ]);

  const ranks = new Map<string, number>();
  const claimed = new Set<string>();
  const claim = (log: (typeof logs)[number]) => {
    claimed.add(String(log._id));
    const key = materialRankKey(log.productId, log.billingType, log.complimentary);
    if (!ranks.has(key)) ranks.set(key, ranks.size);
  };
  // Mirrors sourceFilter() in services/challan.ts: legacy rows may lack `source`.
  const sourceMatches = (logSource: string | undefined, challanSource: string | undefined) =>
    challanSource === "vendor" ? logSource === "vendor" : logSource == null || logSource === "inventory";

  for (const challan of challans) {
    for (const log of logs) {
      if (claimed.has(String(log._id))) continue;
      const belongs = challan.stockTransferNo
        ? log.stockTransferNo === challan.stockTransferNo
        : new Date(log.date).toISOString().slice(0, 10) === challan.dispatchDate &&
          sourceMatches(log.source, challan.source);
      if (belongs) claim(log);
    }
  }
  for (const log of logs) if (!claimed.has(String(log._id))) claim(log);

  return ranks;
}

export async function getProjectOverviewData(id: string, opts?: { fullHistory?: boolean }) {
  const movementLimit = opts?.fullHistory ? 2000 : 20;
  const project = await Project.findOne({ _id: id, isDeleted: { $ne: true } })
    .populate("customer", "companyName contactPerson city")
    .populate("projectManager", "name")
    .populate("projectEngineer", "name")
    .lean();
  if (!project) return null;

  const oid = new mongoose.Types.ObjectId(id);
  const [{ economics, materials }, boq, costs, oldTransactions, siteLogs, sites, tasks, challanRanks] = await Promise.all([
    computeEconomics({ _id: oid }),
    BoqItem.find({ project: oid }).sort({ itemNo: 1 }).lean(),
    ProjectCost.find({ project: oid }).sort({ date: -1 }).lean(),
    StockTransaction.find({ project: oid, type: { $in: SITE_MOVES } })
      .populate("product", "sku name unit purchasePrice")
      .populate("createdBy", "name")
      .sort({ createdAt: -1 })
      .limit(movementLimit)
      .lean(),
    ProjectSiteLog.find({ project: oid })
      .populate("material", "productId name unit category countedUnit countedUnitSize")
      .populate("createdBy", "name")
      .sort({ date: -1 })
      .limit(movementLimit)
      .lean(),
    Site.find({ project: oid, isDeleted: { $ne: true } }).select("siteId name city status").lean(),
    Task.find({ project: oid, isDeleted: { $ne: true }, status: { $ne: "completed" } })
      .select("title status priority dueDate")
      .sort({ dueDate: 1 })
      .limit(8)
      .lean(),
    challanSequenceRanks(oid),
  ]);

  // Merge old stock transactions and new site logs into a unified transactions array
  const TYPE_MAP: Record<string, string> = { dispatch: "site_issue", consumed: "consumed", returned: "site_return" };
  const newTransactions = siteLogs.map((l) => {
    const mat = l.material as unknown as {
      productId: string;
      name: string;
      unit: string;
      category: string;
      countedUnit?: string;
      countedUnitSize?: number;
    } | null;
    return {
      _id: l._id,
      type: TYPE_MAP[l.type] ?? l.type,
      quantity: l.quantity,
      pieces: l.pieces,
      piecesFor: l.piecesFor,
      sendId: l.sendId,
      createdAt: l.date,
      notes: l.note,
      product: mat
        ? { sku: mat.productId, name: mat.name, unit: mat.unit, purchasePrice: l.rate, countedUnit: mat.countedUnit, countedUnitSize: mat.countedUnitSize }
        : undefined,
      createdBy: l.createdBy as unknown as { name: string } | undefined,
    };
  });

  // Combine and sort by date descending, take the top N (20 on screen, full history for reports)
  const allTransactions = [...oldTransactions, ...newTransactions]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, movementLimit);

  return {
    project,
    economics: economics[0],
    // Material position follows the challan sequence (first appearance across
    // the project's challans, oldest first) instead of balance value, so the
    // list reads the way the goods actually arrived. Rows with no challan
    // appearance keep their relative order after the sequenced ones.
    materials: materials.sort((a, b) => {
      const rankA = challanRanks.get(materialRankKey(a.sku, a.billingType));
      const rankB = challanRanks.get(materialRankKey(b.sku, b.billingType));
      if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
      if (rankA !== undefined) return -1;
      if (rankB !== undefined) return 1;
      return 0;
    }),
    boq,
    costs,
    transactions: allTransactions,
    sites,
    tasks,
  };
}

export type ProjectOverviewData = NonNullable<Awaited<ReturnType<typeof getProjectOverviewData>>>;
