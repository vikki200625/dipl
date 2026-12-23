import type mongoose from "mongoose";
import { MaterialShortage } from "@/server/models/material-shortage";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import * as X from "@/lib/exact-money";

type Id = mongoose.Types.ObjectId | string;
const ZERO = X.exact(0);

/** Material reached (or left for) the project: take it off what Procurement still has to buy, oldest shortage first. */
export async function coverShortages(project: Id, material: Id, quantity: number): Promise<void> {
  let left = X.exact(quantity);
  const rows = await MaterialShortage.find({ project, material, status: { $in: ["open", "ordered"] } }).sort({ createdAt: 1 });
  for (const row of rows) {
    if (X.cmp(left, ZERO) <= 0) break;
    const need = X.exact(row.quantity);
    if (X.cmp(need, left) <= 0) {
      row.status = "fulfilled";
      left = X.sub(left, need);
    } else {
      row.quantity = X.toNumber(X.sub(need, left));
      left = ZERO;
    }
    await row.save();
  }
}

/**
 * A supplier delivered straight to the project. That delivery is recorded as its own row, so the
 * same quantity must come off the request still waiting for stock or it would be counted twice.
 * Requests that already hold godown stock are left alone.
 */
export async function settlePendingWithVendorDelivery(project: Id, material: Id, quantity: number): Promise<void> {
  let left = X.exact(quantity);
  const rows = await ProjectSiteLog.find({
    project,
    material,
    type: "dispatch",
    deliveryStatus: "requested",
    reserved: { $ne: true },
  }).sort({ date: 1, _id: 1 });
  for (const row of rows) {
    if (X.cmp(left, ZERO) <= 0) break;
    const pending = X.exact(row.quantity);
    if (X.cmp(pending, left) <= 0) {
      await ProjectSiteLog.deleteOne({ _id: row._id, deliveryStatus: "requested" });
      left = X.sub(left, pending);
    } else {
      const rest = X.sub(pending, left);
      const value = X.mul(rest, X.exact(row.rateExact ?? row.rate));
      await ProjectSiteLog.updateOne(
        { _id: row._id, deliveryStatus: "requested" },
        { $set: { quantity: X.toNumber(rest), value: X.toNumber(value), valueExact: X.toText(value) } }
      );
      left = ZERO;
    }
  }
  await coverShortages(project, material, quantity);
}
