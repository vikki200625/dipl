import crypto from "crypto";
import mongoose from "mongoose";
import { Challan } from "@/server/models/challan";
import { Site } from "@/server/models/site";
import { ProjectSiteLog } from "@/server/models/project-site-log";

const SENT = ["in_transit", "delivered"];

/** Opens the challan for a project's dispatch day, generating it first if it does not exist yet. */
export async function openChallanForDay(projectId: string, date: string, userId?: string) {
  const existing = await Challan.findOne({ project: projectId, dispatchDate: date });
  if (existing) return existing;

  const start = new Date(`${date}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const eligible = await ProjectSiteLog.countDocuments({
    type: "dispatch",
    project: projectId,
    deliveryStatus: { $in: SENT },
    date: { $gte: start, $lt: end },
  });
  if (eligible === 0) return null;

  const count = await Challan.countDocuments();
  for (let attempt = 0; attempt < 5; attempt++) {
    const challanNo = `CH-${String(count + 1 + attempt).padStart(4, "0")}`;
    try {
      return await Challan.create({ challanNo, project: projectId, dispatchDate: date, placeOfSupply: "Maharashtra", createdBy: userId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!msg.includes("E11000")) throw err;
      const again = await Challan.findOne({ project: projectId, dispatchDate: date });
      if (again) return again;
    }
  }
  return null;
}

/** A challan's own share link, for handing to something outside the app (e.g. a WhatsApp document attachment). */
export async function getChallanShareToken(challanId: mongoose.Types.ObjectId | string) {
  const challan = await Challan.findById(challanId);
  if (!challan) return null;
  if (!challan.shareToken) {
    challan.shareToken = crypto.randomBytes(16).toString("hex");
    await challan.save();
  }
  return challan.shareToken;
}

/** One challan with its goods (read live from that day's in-transit / delivered dispatches) and both parties. */
export async function getChallanDetail(challanId: string) {
  const challan = await Challan.findById(challanId)
    .populate({
      path: "project",
      select: "projectId name location customer",
      populate: { path: "customer", select: "companyName address city state pincode gst phone contactPerson" },
    })
    .populate("createdBy", "name")
    .lean<Record<string, unknown> & { project: { _id: unknown } | null; dispatchDate: string }>();
  if (!challan || !challan.project) return null;

  const start = new Date(`${challan.dispatchDate}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const [lines, site] = await Promise.all([
    ProjectSiteLog.find({
      type: "dispatch",
      project: challan.project._id,
      deliveryStatus: { $in: SENT },
      date: { $gte: start, $lt: end },
    })
      .populate("material", "name make size unit")
      .sort({ date: 1 })
      .lean(),
    Site.findOne({ project: challan.project._id, isDeleted: { $ne: true } })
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
