import crypto from "crypto";
import mongoose from "mongoose";
import { Challan } from "@/server/models/challan";
import { Site } from "@/server/models/site";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { nextChallanNo } from "@/server/services/order-no";

const SENT = ["in_transit", "delivered"];

/**
 * Matches a dispatch line's or challan's journey for a Mongo query. Pre-migration
 * documents have no `source` field at all — a plain `{ source: "inventory" }` filter
 * would silently exclude them, since Mongo does not match a missing field against a
 * literal. Treat "inventory" as "inventory" OR absent; "vendor" has always been set
 * explicitly at creation, so it needs no such fallback.
 */
export function sourceFilter(source: "vendor" | "inventory") {
  return source === "inventory" ? { $in: ["inventory", null] } : source;
}

/** Opens the challan for a project's dispatch day and journey, generating it first if it does not exist yet. */
export async function openChallanForDay(projectId: string, date: string, source: "vendor" | "inventory", userId?: string) {
  const existing = await Challan.findOne({ project: projectId, dispatchDate: date, source: sourceFilter(source) });
  if (existing) return existing;

  const start = new Date(`${date}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const eligible = await ProjectSiteLog.countDocuments({
    type: "dispatch",
    project: projectId,
    source: sourceFilter(source),
    deliveryStatus: { $in: SENT },
    date: { $gte: start, $lt: end },
  });
  if (eligible === 0) return null;

  for (let attempt = 0; attempt < 5; attempt++) {
    const challanNo = await nextChallanNo();
    try {
      return await Challan.create({ challanNo, project: projectId, dispatchDate: date, source, placeOfSupply: "Maharashtra", createdBy: userId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!msg.includes("E11000")) throw err;
      const again = await Challan.findOne({ project: projectId, dispatchDate: date, source: sourceFilter(source) });
      if (again) return again;
    }
  }
  return null;
}

/** A challan's own share link, for handing to something outside the app (e.g. a WhatsApp document attachment). */
export async function getChallanShareToken(challanId: mongoose.Types.ObjectId | string) {
  const existing = await Challan.findById(challanId).select("shareToken").lean<{ shareToken?: string }>();
  if (!existing) return null;
  if (existing.shareToken) return existing.shareToken;

  // Atomically claim the token slot: only the first of two concurrent callers wins and
  // generates one, so an already-shared link can never be silently replaced by another.
  const claimed = await Challan.findOneAndUpdate(
    { _id: challanId, shareToken: { $in: [null, undefined] } },
    { $set: { shareToken: crypto.randomBytes(16).toString("hex") } },
    { new: true }
  ).select("shareToken").lean<{ shareToken?: string }>();

  if (claimed?.shareToken) return claimed.shareToken;

  // Lost the race — re-read whatever the winner wrote.
  const again = await Challan.findById(challanId).select("shareToken").lean<{ shareToken?: string }>();
  return again?.shareToken ?? null;
}

/** One challan with its goods (read live from that day's in-transit / delivered dispatches) and both parties. */
export async function getChallanDetail(challanId: string) {
  const challan = await Challan.findById(challanId)
    .populate({
      path: "project",
      select: "projectId name location customer isDeleted",
      populate: { path: "customer", select: "companyName address city state pincode gst phone contactPerson" },
    })
    .populate("createdBy", "name")
    .lean<Record<string, unknown> & { project: { _id: unknown; isDeleted?: boolean } | null; dispatchDate: string; source?: "vendor" | "inventory" }>();
  // populate() doesn't filter a soft-deleted project out — without this, a share-token
  // link or direct fetch would keep serving a challan for a project that's been deleted.
  if (!challan || !challan.project || challan.project.isDeleted) return null;

  const start = new Date(`${challan.dispatchDate}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const [lines, site] = await Promise.all([
    ProjectSiteLog.find({
      type: "dispatch",
      project: challan.project._id,
      source: sourceFilter(challan.source ?? "inventory"),
      deliveryStatus: { $in: SENT },
      date: { $gte: start, $lt: end },
    })
      .populate("material", "name make size unit countedUnit countedUnitSize")
      .sort({ date: 1 })
      .lean(),
    // Not a real fix for multi-site projects (there's no field recording which site a
    // dispatch actually went to) — just makes the arbitrary pick deterministic instead
    // of flipping between page loads.
    Site.findOne({ project: challan.project._id, isDeleted: { $ne: true } })
      .sort({ createdAt: 1 })
      .select("name address city state pincode contactPerson contactNumber")
      .lean(),
  ]);

  return { ...challan, lines, site };
}

export async function getChallanByShareToken(token: string) {
  const challan = await Challan.findOne({ shareToken: token }).select("_id").lean<{ _id: mongoose.Types.ObjectId }>();
  if (!challan) return null;
  return getChallanDetail(String(challan._id));
}
