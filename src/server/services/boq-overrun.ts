import mongoose from "mongoose";
import { ProjectMaterial } from "@/server/models/project-material";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { resolveCatalogItems } from "@/server/services/catalog";

/**
 * Expected (BOQ) quantity against what has been asked for, per project + item.
 *
 * - expected = ProjectMaterial.planned (Expected materials), either catalogue,
 *   matched to site logs by the catalogue code (sku / productId), not by _id.
 * - asked = every dispatch line for the item (requested, in transit, delivered)
 *   minus what came back to the godown.
 *
 * Only items with an expected quantity are listed here. A request for anything else
 * is outside the BOQ and is held for approval too (see boqExcess in requirements.ts).
 */
export interface BoqUsage {
  projectId: string;
  sku: string;
  name: string;
  size?: string;
  unit: string;
  planned: number;
  asked: number;
}

export const boqKey = (projectId: string, sku: string) => `${projectId}|${sku}`;

/** Tiny float noise from summing decimals must not read as "over". */
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** What each project has asked for so far (net of returns) per item, whether or not the item is on its BOQ. */
export async function askedByItem(projects: mongoose.Types.ObjectId[]): Promise<Map<string, number>> {
  const moves = await ProjectSiteLog.aggregate<{ _id: { project: mongoose.Types.ObjectId; sku: string }; asked: number }>([
    { $match: { project: { $in: projects }, type: { $in: ["dispatch", "returned"] } } },
    {
      $group: {
        _id: { project: "$project", sku: "$productId" },
        asked: { $sum: { $cond: [{ $eq: ["$type", "returned"] }, { $multiply: ["$quantity", -1] }, "$quantity"] } },
      },
    },
  ]);
  return new Map(moves.map((m) => [boqKey(String(m._id.project), m._id.sku), Math.max(0, r4(m.asked))]));
}

export async function boqUsage(projectIds?: (string | mongoose.Types.ObjectId)[]): Promise<Map<string, BoqUsage>> {
  const ids = projectIds?.map((p) => new mongoose.Types.ObjectId(String(p)));
  const planFilter: Record<string, unknown> = { planned: { $gt: 0 } };
  if (ids) planFilter.project = { $in: ids };

  const plans = await ProjectMaterial.find(planFilter).select("project product planned").lean<
    { project: mongoose.Types.ObjectId; product: mongoose.Types.ObjectId; planned: number }[]
  >();
  const usage = new Map<string, BoqUsage>();
  if (plans.length === 0) return usage;

  const catalog = await resolveCatalogItems(plans.map((p) => p.product));
  for (const p of plans) {
    const item = catalog.get(String(p.product));
    if (!item) continue;
    const key = boqKey(String(p.project), item.sku);
    const row = usage.get(key);
    if (row) row.planned = r4(row.planned + p.planned);
    else
      usage.set(key, {
        projectId: String(p.project),
        sku: item.sku,
        name: item.name,
        size: item.size,
        unit: item.unit,
        planned: p.planned,
        asked: 0,
      });
  }

  const projects = [...new Set(plans.map((p) => String(p.project)))].map((p) => new mongoose.Types.ObjectId(p));
  const asked = await askedByItem(projects);
  for (const [key, quantity] of asked) {
    const row = usage.get(key);
    if (row) row.asked = quantity;
  }
  return usage;
}

/** How much of `requested` (already counted inside `asked`) is beyond the expected quantity. */
export function overPart(requested: number, u: Pick<BoqUsage, "planned" | "asked"> | undefined): number {
  if (!u) return 0;
  return Math.min(requested, Math.max(0, r4(u.asked - u.planned)));
}
