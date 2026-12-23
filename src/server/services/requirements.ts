import mongoose from "mongoose";
import { InventoryLog } from "@/server/models/inventory-log";
import { MaterialShortage } from "@/server/models/material-shortage";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { RequirementApproval, type IRequirementApproval } from "@/server/models/requirement-approval";
import { askedByItem, boqKey, boqUsage } from "@/server/services/boq-overrun";
import { consumeLots } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import { createAuditLog } from "@/lib/audit";
import * as X from "@/lib/exact-money";

export interface RequirementInput {
  project: mongoose.Types.ObjectId;
  material: { _id: mongoose.Types.ObjectId; productId: string; name: string; unit: string };
  quantity: number;
  rate: number;
  billingType: "billable" | "non-billable";
  expectedDate: Date;
  note?: string;
  referenceNo?: string;
  receiverName?: string;
  receiverPhone?: string;
  /** Who asked for it (not who approved it). */
  requestedBy: string;
}

/**
 * Set when a request needs approval: it takes the project past the item's expected (BOQ) quantity,
 * or the item isn't on the BOQ at all (planned 0, so the whole quantity is over).
 */
export async function boqExcess(project: mongoose.Types.ObjectId, sku: string, quantity: number) {
  const key = boqKey(String(project), sku);
  const usage = (await boqUsage([project])).get(key);
  if (!usage) return { planned: 0, asked: (await askedByItem([project])).get(key) ?? 0, overBy: quantity };
  const over = X.sub(X.add(X.exact(usage.asked), X.exact(quantity)), X.exact(usage.planned));
  if (X.cmp(over, X.exact(0)) <= 0) return null;
  return { planned: usage.planned, asked: usage.asked, overBy: X.toNumber(over) };
}

/**
 * Records a requirement. What the godown has is held for the project; what it doesn't have
 * is kept as its own "requested" row, so the project always shows the full quantity it asked
 * for, and is also raised as a shortage for Procurement.
 */
export async function raiseRequirement(input: RequirementInput) {
  const { project, material, quantity } = input;
  const log = await InventoryLog.findOne({ material: material._id }).select("quantityToDispatch").lean();
  let held = 0;
  const want = Math.min(quantity, log?.quantityToDispatch ?? 0);
  if (want > 0) {
    const taken = await InventoryLog.updateOne(
      { material: material._id, quantityToDispatch: { $gte: want } },
      { $inc: { quantityToDispatch: -want } }
    );
    if (taken.modifiedCount === 1) held = want;
  }
  const short = X.toNumber(X.sub(X.exact(quantity), X.exact(held)));

  // One row per price batch, FIFO, for the held part; the part waiting for stock has no batch yet.
  const bands = held > 0 ? await consumeLots(material._id, held, input.rate) : [];
  if (held > 0) await refreshStockValue(material._id);
  const rate = X.exact(input.rate);
  const rows = [
    ...bands.map((b) => ({
      quantity: b.quantity,
      rate: b.rateExact ?? String(b.rate),
      value: b.valueExact ?? String(b.value),
      priceBands: [b],
      reserved: true,
    })),
    ...(short > 0
      ? [{ quantity: short, rate: X.toText(rate), value: X.toText(X.mul(X.exact(short), rate)), priceBands: [], reserved: false }]
      : []),
  ];

  const now = new Date();
  const entries = [];
  for (const row of rows) {
    entries.push(
      await ProjectSiteLog.create({
        project,
        material: material._id,
        productId: material.productId,
        type: "dispatch",
        quantity: row.quantity,
        rate: Number(row.rate),
        rateExact: row.rate,
        value: Number(row.value),
        valueExact: row.value,
        priceBands: row.priceBands,
        date: now,
        requestedAt: now,
        deliveryStatus: "requested",
        reserved: row.reserved,
        expectedDate: input.expectedDate,
        complimentary: input.billingType === "non-billable",
        billingType: input.billingType,
        referenceNo: input.referenceNo,
        receiverName: input.receiverName,
        receiverPhone: input.receiverPhone,
        note: input.note,
        createdBy: input.requestedBy,
      })
    );
  }

  await createAuditLog({
    userId: input.requestedBy,
    action: "create",
    module: "project_site_logs",
    recordId: entries[0]._id.toString(),
    newValue: { project: String(project), material: material.productId, quantity, held, short, billingType: input.billingType, rows: entries.length },
  });

  let shortage = null;
  if (short > 0) {
    shortage = await MaterialShortage.create({
      project,
      material: material._id,
      productId: material.productId,
      name: material.name,
      unit: material.unit,
      requiredQty: quantity,
      availableQty: held,
      quantity: short,
      billingType: input.billingType,
      expectedDate: input.expectedDate,
      createdBy: input.requestedBy,
    });
    await createAuditLog({
      userId: input.requestedBy,
      action: "create",
      module: "material_shortages",
      recordId: shortage._id.toString(),
      newValue: { project: String(project), material: material.productId, short },
    });
  }
  return { entry: entries[0], entries, shortage, reserved: held, short };
}

type Decision =
  | { ok: true; status: "approved" | "rejected"; reserved?: number; short?: number }
  | { ok: false; status: number; code: string; message: string };

/** Approve: the requirement is raised now, against today's stock. Reject: it is closed and never counts. */
export async function decideApproval(id: string, approve: boolean, userId: string, note?: string): Promise<Decision> {
  // Claimed in one step, so two approvers can never raise the same requirement twice.
  const held = await RequirementApproval.findOneAndUpdate(
    { _id: id, status: "pending" },
    { $set: { status: approve ? "approved" : "rejected", decidedBy: userId, decidedAt: new Date(), ...(note ? { decisionNote: note } : {}) } },
    { new: true }
  ).lean<IRequirementApproval>();
  if (!held) return { ok: false, status: 409, code: "ALREADY_DECIDED", message: "This request has already been decided" };

  let raised: Awaited<ReturnType<typeof raiseRequirement>> | null = null;
  if (approve) {
    try {
      raised = await raiseRequirement({
        project: held.project,
        material: { _id: held.material, productId: held.productId, name: held.name, unit: held.unit },
        quantity: held.quantity,
        rate: held.rate,
        billingType: held.billingType,
        expectedDate: held.expectedDate,
        note: held.note,
        requestedBy: String(held.createdBy ?? userId),
      });
    } catch (err) {
      await RequirementApproval.updateOne(
        { _id: id },
        { $set: { status: "pending" }, $unset: { decidedBy: 1, decidedAt: 1, decisionNote: 1 } }
      );
      throw err;
    }
  }
  await createAuditLog({
    userId,
    action: approve ? "approve" : "reject",
    module: "requirement_approvals",
    recordId: id,
    newValue: { project: String(held.project), material: held.productId, quantity: held.quantity, overBy: held.overBy, ...(note ? { note } : {}) },
  });
  return { ok: true, status: approve ? "approved" : "rejected", ...(raised ? { reserved: raised.reserved, short: raised.short } : {}) };
}
