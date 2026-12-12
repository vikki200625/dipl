import mongoose from "mongoose";
import { Project } from "@/server/models/project";
import { BoqItem } from "@/server/models/boq-item";
import { ProjectCost } from "@/server/models/project-cost";
import { StockTransaction } from "@/server/models/stock-transaction";
import { ProjectSiteLog } from "@/server/models/project-site-log";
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
export async function getProjectOverviewData(id: string, opts?: { fullHistory?: boolean }) {
  const movementLimit = opts?.fullHistory ? 2000 : 20;
  const project = await Project.findOne({ _id: id, isDeleted: { $ne: true } })
    .populate("customer", "companyName contactPerson city")
    .populate("projectManager", "name")
    .populate("projectEngineer", "name")
    .lean();
  if (!project) return null;

  const oid = new mongoose.Types.ObjectId(id);
  const [{ economics, materials }, boq, costs, oldTransactions, siteLogs, sites, tasks] = await Promise.all([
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
    materials: materials.sort((a, b) => b.balanceValue - a.balanceValue),
    boq,
    costs,
    transactions: allTransactions,
    sites,
    tasks,
  };
}

export type ProjectOverviewData = NonNullable<Awaited<ReturnType<typeof getProjectOverviewData>>>;
