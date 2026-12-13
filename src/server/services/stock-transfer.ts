import mongoose from "mongoose";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { Project } from "@/server/models/project";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { StockTransfer, type TransferParty, type IStockTransferLine } from "@/server/models/stock-transfer";
import { computeEconomics } from "@/server/services/project-economics";
import { nextTransferNo } from "@/server/services/order-no";
import { createAuditLog } from "@/lib/audit";

export type { TransferParty };

const EPS = 1e-6;

export interface TransferLineInput {
  material: string;
  quantity: number;
}

export interface CreateTransferInput {
  fromType: TransferParty;
  fromProject?: string;
  toType: TransferParty;
  toProject?: string;
  lines: TransferLineInput[];
  date?: Date;
  notes?: string;
}

export class TransferError extends Error {}

/** A project's materials with stock still at site (what can be moved out of it). */
export async function transferableMaterials(projectId: string) {
  const { materials } = await computeEconomics({ _id: new mongoose.Types.ObjectId(projectId) });
  return materials
    .filter((m) => m.source === "material" && m.balance > EPS)
    .map((m) => ({
      materialId: m.productId, // the real Material _id for "material" source rows
      sku: m.sku,
      name: m.name,
      unit: m.unit,
      countedUnit: m.countedUnit,
      countedUnitSize: m.countedUnitSize,
      category: m.category,
      balance: m.balance,
      rate: m.rate,
    }));
}

/**
 * Moves material from one place to another and generates the transfer document for it.
 * Every line is validated against the sender's actual stock before anything is written,
 * so a rejected line never leaves a partial transfer behind.
 */
export async function createStockTransfer(input: CreateTransferInput, userId: string) {
  if (input.fromType === "inventory" && input.toType === "inventory")
    throw new TransferError("Choose a destination other than inventory");
  if (input.fromType === "project" && input.toType === "project" && input.fromProject === input.toProject)
    throw new TransferError("The source and destination projects must be different");
  if (input.lines.length === 0) throw new TransferError("Add at least one material");

  const ids = input.lines.map((l) => l.material);
  if (ids.some((id) => !mongoose.isValidObjectId(id))) throw new TransferError("One of the materials is invalid");
  if (new Set(ids).size !== ids.length) throw new TransferError("A material can appear only once");
  if (input.lines.some((l) => !Number.isFinite(l.quantity) || !(l.quantity > 0)))
    throw new TransferError("Every line needs a quantity above zero");

  const materials = await Material.find({ _id: { $in: ids }, isActive: { $ne: false } }).lean();
  const materialById = new Map(materials.map((m) => [String(m._id), m]));
  if (materials.length !== ids.length) throw new TransferError("One of the materials no longer exists");

  let fromProject: { _id: mongoose.Types.ObjectId; name: string } | null = null;
  if (input.fromType === "project") {
    if (!input.fromProject || !mongoose.isValidObjectId(input.fromProject)) throw new TransferError("Choose the project to move material out of");
    fromProject = await Project.findOne({ _id: input.fromProject, isDeleted: { $ne: true } }).select("name").lean();
    if (!fromProject) throw new TransferError("Source project not found");
  }
  let toProject: { _id: mongoose.Types.ObjectId; name: string } | null = null;
  if (input.toType === "project") {
    if (!input.toProject || !mongoose.isValidObjectId(input.toProject)) throw new TransferError("Choose the project to move material into");
    toProject = await Project.findOne({ _id: input.toProject, isDeleted: { $ne: true } }).select("name").lean();
    if (!toProject) throw new TransferError("Destination project not found");
  }

  // Resolve how much is available where it's coming from, and at what rate, up
  // front — so every line is known-good before anything is actually written.
  type Resolved = { materialId: string; quantity: number; rate: number };
  let resolved: Resolved[];

  if (input.fromType === "project") {
    const available = await transferableMaterials(input.fromProject!);
    const byId = new Map(available.map((m) => [m.materialId, m]));
    resolved = input.lines.map((l) => {
      const m = materialById.get(l.material)!;
      const row = byId.get(l.material);
      const balance = row?.balance ?? 0;
      if (l.quantity > balance + EPS)
        throw new TransferError(`Only ${balance} ${m.unit} of ${m.name} available at ${fromProject!.name}`);
      return { materialId: l.material, quantity: l.quantity, rate: row?.rate ?? 0 };
    });
  } else {
    const logs = await InventoryLog.find({ material: { $in: ids } }).lean();
    const byId = new Map(logs.map((l) => [String(l.material), l]));
    resolved = input.lines.map((l) => {
      const m = materialById.get(l.material)!;
      const log = byId.get(l.material);
      const available = log?.quantityToDispatch ?? 0;
      if (l.quantity > available + EPS)
        throw new TransferError(`Only ${available} ${m.unit} of ${m.name} available in inventory`);
      return { materialId: l.material, quantity: l.quantity, rate: log?.purchasePrice ?? 0 };
    });
  }

  const date = input.date ?? new Date();
  const transferNo = await nextTransferNo();
  const fromLabel = input.fromType === "project" ? fromProject!.name : "Inventory / Warehouse";
  const toLabel = input.toType === "project" ? toProject!.name : "Inventory / Warehouse";

  const lines: IStockTransferLine[] = [];
  for (const r of resolved) {
    const m = materialById.get(r.materialId)!;
    const value = r.quantity * r.rate;

    if (input.fromType === "project") {
      await ProjectSiteLog.create({
        project: fromProject!._id,
        material: m._id,
        productId: m.productId,
        type: "returned",
        quantity: r.quantity,
        rate: r.rate,
        value,
        date,
        billingType: "billable",
        referenceNo: transferNo,
        note: `Transferred to ${toLabel}`,
        createdBy: userId,
      });
    } else {
      const taken = await InventoryLog.updateOne(
        { material: m._id, quantityToDispatch: { $gte: r.quantity - EPS } },
        { $inc: { quantityToDispatch: -r.quantity } }
      );
      if (taken.modifiedCount !== 1) throw new TransferError(`Insufficient stock available to move ${m.name} out of inventory`);
    }

    if (input.toType === "project") {
      await ProjectSiteLog.create({
        project: toProject!._id,
        material: m._id,
        productId: m.productId,
        type: "dispatch",
        quantity: r.quantity,
        rate: r.rate,
        value,
        date,
        deliveryStatus: "delivered",
        billingType: "billable",
        source: "inventory",
        referenceNo: transferNo,
        deliveredAt: date,
        note: `Transferred from ${fromLabel}`,
        createdBy: userId,
      });
    } else {
      let log = await InventoryLog.findOne({ material: m._id });
      if (!log) {
        log = new InventoryLog({
          material: m._id,
          productId: m.productId,
          sheet: m.sheet,
          quantity: 0,
          quantityToDispatch: 0,
          purchasePrice: r.rate,
          totalValue: 0,
          addedAt: date,
        });
      }
      log.quantity += r.quantity;
      log.quantityToDispatch += r.quantity;
      log.totalValue = log.quantity * log.purchasePrice;
      await log.save();
    }

    lines.push({
      material: m._id,
      productId: m.productId,
      name: m.name,
      make: m.make,
      size: m.size,
      unit: m.unit,
      countedUnit: m.countedUnit,
      countedUnitSize: m.countedUnitSize,
      quantity: r.quantity,
      rate: r.rate,
      value,
    });
  }

  const transfer = await StockTransfer.create({
    transferNo,
    date,
    fromType: input.fromType,
    fromProject: fromProject?._id,
    toType: input.toType,
    toProject: toProject?._id,
    lines,
    totalValue: lines.reduce((s, l) => s + l.value, 0),
    notes: input.notes,
    createdBy: userId,
  });

  await createAuditLog({
    userId,
    action: "create",
    module: "stock_transfers",
    recordId: transfer._id.toString(),
    newValue: { transferNo, fromType: input.fromType, toType: input.toType, from: fromLabel, to: toLabel, lines: lines.length },
  });

  return transfer;
}

export async function getStockTransferDetail(id: string) {
  return StockTransfer.findById(id)
    .populate("fromProject", "projectId name location")
    .populate("toProject", "projectId name location")
    .populate("createdBy", "name")
    .lean();
}
