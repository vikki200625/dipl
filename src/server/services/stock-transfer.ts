import mongoose from "mongoose";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { Project } from "@/server/models/project";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Challan } from "@/server/models/challan";
import { StockTransfer, type TransferParty, type IStockTransfer, type IStockTransferLine } from "@/server/models/stock-transfer";
import { computeEconomics } from "@/server/services/project-economics";
import { nextTransferNo, nextChallanNo } from "@/server/services/order-no";
import { createAuditLog } from "@/lib/audit";
import { recordChange, recordMaterialChange } from "@/server/services/project-changes";
import { consumeLots, receiveLot } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import * as X from "@/lib/exact-money";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import type { IPriceBand } from "@/server/models/project-site-log";

export type { TransferParty };

const EPS = 1e-6;

export interface TransferLineInput {
  material: string;
  quantity: number;
  /** Pipe only: pieces counted by hand. */
  pieces?: unknown;
  /** Which nature's balance to move when the source project holds the material
      as both billable and non-billable. Optional when only one nature exists
      (and always derived from the catalogue marking for inventory sources). */
  billingType?: "billable" | "non-billable";
}

export interface CreateTransferInput {
  fromType: TransferParty;
  fromProject?: string;
  toType: TransferParty;
  toProject?: string;
  lines: TransferLineInput[];
  date?: Date;
  senderName?: string;
  senderPhone?: string;
  receiverName?: string;
  receiverPhone?: string;
  notes?: string;
}

export class TransferError extends Error {}

/** A project's materials with stock still at site (what can be moved out of it). */
export async function transferableMaterials(projectId: string) {
  const { materials } = await computeEconomics({ _id: new mongoose.Types.ObjectId(projectId) });
  const rows = materials.filter((m) => m.source === "material" && m.balance > EPS);

  // computeEconomics doesn't carry `size` through its aggregation — fetch it separately,
  // keyed by the same Material _id rows already resolved to (m.productId here).
  const ids = rows.map((m) => m.productId).filter((id) => mongoose.isValidObjectId(id));
  const sizeById = new Map(
    (await Material.find({ _id: { $in: ids } }).select("size").lean()).map((m) => [String(m._id), m.size])
  );

  return rows.map((m) => ({
    materialId: m.productId, // the real Material _id for "material" source rows
    sku: m.sku,
    name: m.name,
    size: sizeById.get(String(m.productId)),
    unit: m.unit,
    countedUnit: m.countedUnit,
    countedUnitSize: m.countedUnitSize,
    category: m.category,
    billingType: m.billingType,
    balance: m.balance,
    rate: m.rate,
    rateExact: m.rateExact,
    remainingBands: m.remainingBands,
  }));
}

type ResolvedLine = {
  materialId: string;
  quantity: number;
  pieces?: number;
  rate: number;
  /** Exact text of `rate`. */
  rateText?: string;
  /** For a project source: the batches still at site, oldest first. */
  bands?: { quantity: number; rate: string }[];
  billingType: "billable" | "non-billable";
};

/** Takes `qty` off the front of the batches (oldest first); any part they do not cover is at `fallback`. Exact. */
function takeBands(bands: { quantity: number; rate: string }[], qty: number, fallback: string): IPriceBand[] {
  const out: IPriceBand[] = [];
  let need = X.exact(qty);
  const push = (q: X.Exact, rate: X.Exact) => {
    const value = X.mul(q, rate);
    out.push({ rate: X.toNumber(rate), rateExact: X.toText(rate), quantity: X.toNumber(q), value: X.toNumber(value), valueExact: X.toText(value) });
  };
  for (const b of bands) {
    if (!(X.cmp(need, X.exact(0)) > 0)) break;
    const take = X.min(need, X.exact(b.quantity));
    if (X.isZero(take)) continue;
    push(take, X.exact(b.rate));
    need = X.sub(need, take);
  }
  if (X.cmp(need, X.exact(0)) > 0) push(need, X.exact(fallback));
  return out;
}
type PartyRef = { _id: mongoose.Types.ObjectId; name: string };
type MaterialDoc = { _id: mongoose.Types.ObjectId; productId: string; name: string; make?: string; size?: string; unit: string; sheet?: string; countedUnit?: string; countedUnitSize?: number; billingType?: string };

/**
 * Validates a transfer request and works out, for each line, how much is
 * actually available where it's coming from and at what rate — without
 * writing anything. `freed` adds back capacity an in-flight edit's own
 * reversal will return to the same source, so editing a transfer down (or
 * to the same amount) doesn't fail against stock it is about to give back.
 */
async function resolveTransferLines(input: CreateTransferInput, freed: Map<string, number> = new Map()) {
  if (input.fromType === "inventory" && input.toType === "inventory")
    throw new TransferError("Choose a destination other than inventory");
  if (input.fromType === "project" && input.toType === "project" && input.fromProject === input.toProject)
    throw new TransferError("The source and destination projects must be different");
  if (input.lines.length === 0) throw new TransferError("Add at least one material");

  const ids = input.lines.map((l) => l.material);
  if (ids.some((id) => !mongoose.isValidObjectId(id))) throw new TransferError("One of the materials is invalid");
  const pairKeys = input.lines.map((l) => `${l.material}|${l.billingType ?? ""}`);
  if (new Set(pairKeys).size !== pairKeys.length)
    throw new TransferError("A material can appear only once per billing nature");
  if (input.lines.some((l) => !Number.isFinite(l.quantity) || !(l.quantity > 0)))
    throw new TransferError("Every line needs a quantity above zero");
  if (input.lines.some((l) => parsePieces(l.pieces) === null)) throw new TransferError(PIECES_ERROR);

  const materials = await Material.find({ _id: { $in: ids }, isActive: { $ne: false } }).lean<MaterialDoc[]>();
  const materialById = new Map(materials.map((m) => [String(m._id), m]));
  if (materials.length !== ids.length) throw new TransferError("One of the materials no longer exists");

  let fromProject: PartyRef | null = null;
  if (input.fromType === "project") {
    if (!input.fromProject || !mongoose.isValidObjectId(input.fromProject)) throw new TransferError("Choose the project to move material out of");
    fromProject = await Project.findOne({ _id: input.fromProject, isDeleted: { $ne: true } }).select("name").lean();
    if (!fromProject) throw new TransferError("Source project not found");
  }
  let toProject: PartyRef | null = null;
  if (input.toType === "project") {
    if (!input.toProject || !mongoose.isValidObjectId(input.toProject)) throw new TransferError("Choose the project to move material into");
    toProject = await Project.findOne({ _id: input.toProject, isDeleted: { $ne: true } }).select("name").lean();
    if (!toProject) throw new TransferError("Destination project not found");
  }

  let resolved: ResolvedLine[];
  if (input.fromType === "project") {
    const available = await transferableMaterials(input.fromProject!);
    const rowsByMaterial = new Map<string, typeof available>();
    for (const r of available) {
      const arr = rowsByMaterial.get(r.materialId) ?? [];
      arr.push(r);
      rowsByMaterial.set(r.materialId, arr);
    }
    resolved = input.lines.map((l) => {
      const m = materialById.get(l.material)!;
      const candidates = rowsByMaterial.get(l.material) ?? [];
      // The same material can sit at the project as billable AND non-billable
      // stock; the moves must name which nature they draw from.
      const row =
        candidates.find((r) => r.billingType === l.billingType) ??
        (l.billingType ? undefined : candidates.length === 1 ? candidates[0] : undefined);
      if (!l.billingType && candidates.length > 1)
        throw new TransferError(`${m.name} exists at ${fromProject!.name} as both billable and non-billable stock — pick which nature to move`);
      const nature = (row?.billingType ?? l.billingType ?? "billable") as "billable" | "non-billable";
      const balance = (row?.balance ?? 0) + (freed.get(`${l.material}|${nature}`) ?? 0);
      if (l.quantity > balance + EPS)
        throw new TransferError(`Only ${balance} ${m.unit} of ${m.name} (${nature === "non-billable" ? "non-billable" : "billable"}) available at ${fromProject!.name}`);
      // Preserve the source row's billing nature on both legs of the transfer.
      return { materialId: l.material, quantity: l.quantity, pieces: parsePieces(l.pieces) ?? undefined, rate: row?.rate ?? 0, rateText: row?.rateExact, bands: row?.remainingBands, billingType: nature };
    });
  } else {
    const logs = await InventoryLog.find({ material: { $in: ids } }).lean();
    const byId = new Map(logs.map((l) => [String(l.material), l]));
    resolved = input.lines.map((l) => {
      const m = materialById.get(l.material)!;
      const log = byId.get(l.material);
      const nature: "billable" | "non-billable" = m.billingType === "non-billable" ? "non-billable" : "billable";
      const available = (log?.quantityToDispatch ?? 0) + (freed.get(`${l.material}|${nature}`) ?? freed.get(l.material) ?? 0);
      if (l.quantity > available + EPS)
        throw new TransferError(`Only ${available} ${m.unit} of ${m.name} available in inventory`);
      return { materialId: l.material, quantity: l.quantity, pieces: parsePieces(l.pieces) ?? undefined, rate: log?.purchasePrice ?? 0, billingType: nature };
    });
  }

  const fromLabel = input.fromType === "project" ? fromProject!.name : "DIPL Godown";
  const toLabel = input.toType === "project" ? toProject!.name : "DIPL Godown";
  return { materialById, fromProject, toProject, resolved, fromLabel, toLabel };
}

/**
 * Writes the actual stock movement for a validated set of lines — a
 * "returned" or inventory decrement on the sending side, a "dispatch" (left
 * in_transit, pending arrival confirmation at site — exactly like an
 * ordinary dispatch) or inventory top-up on the receiving side.
 * When the destination is a project, also creates a challan for the transfer.
 */
async function writeTransferLines(
  input: CreateTransferInput,
  materialById: Map<string, MaterialDoc>,
  resolved: ResolvedLine[],
  fromProject: PartyRef | null,
  toProject: PartyRef | null,
  transferNo: string,
  date: Date,
  userId: string,
  fromLabel: string,
  toLabel: string
): Promise<{ lines: IStockTransferLine[]; challanNo: string | null }> {
  let challanNo: string | null = null;

  // Create challan upfront if destination is a project, so lines can reference it
  if (input.toType === "project") {
    challanNo = await nextChallanNo();
    await Challan.create({
      challanNo,
      project: toProject!._id,
      dispatchDate: date.toISOString().slice(0, 10),
      source: "inventory",
      reason: `Stock transfer ${transferNo}`,
      createdBy: userId,
      stockTransferNo: transferNo,
    });
  }

  const lines: IStockTransferLine[] = [];
  for (const r of resolved) {
    const m = materialById.get(r.materialId)!;

    // Price batches this move carries. Out of inventory they are the FIFO lots
    // (one batch -> one line/row, never blended); out of a project it is the
    // project's own next-batch rate.
    let bands: IPriceBand[];
    if (input.fromType === "inventory") {
      const taken = await InventoryLog.updateOne(
        { material: m._id, quantityToDispatch: { $gte: r.quantity - EPS } },
        { $inc: { quantityToDispatch: -r.quantity } }
      );
      if (taken.modifiedCount !== 1) throw new TransferError(`Insufficient stock available to move ${m.name} out of inventory`);
      const log = await InventoryLog.findOne({ material: m._id }).lean();
      bands = await consumeLots(m._id, r.quantity, String(log?.purchasePriceExact ?? r.rate));
      await refreshStockValue(m._id);
    } else {
      // Out of a project: the oldest batch still at site goes first, each at its own rate.
      bands = takeBands(r.bands ?? [], r.quantity, r.rateText ?? String(r.rate));
    }

    const mark = r.pieces && takesPieces(m.unit, m.name) ? { pieces: r.pieces, piecesFor: r.quantity, sendId: new mongoose.Types.ObjectId().toString() } : {};
    for (const band of bands) {
      const rateText = band.rateExact ?? String(band.rate);
      const valueText = band.valueExact ?? String(band.value);
      const value = band.value;

      if (input.fromType === "project") {
        await ProjectSiteLog.create({
          project: fromProject!._id,
          material: m._id,
          productId: m.productId,
          type: "returned",
          quantity: band.quantity,
          ...mark,
          rate: band.rate,
          rateExact: rateText,
          value,
          valueExact: valueText,
          date,
          billingType: r.billingType,
          complimentary: r.billingType === "non-billable",
          referenceNo: transferNo,
          stockTransferNo: transferNo,
          note: `Transferred to ${toLabel}`,
          createdBy: userId,
        });
      }

      if (input.toType === "project") {
        // Left "in_transit", exactly like an ordinary dispatch: it only counts
        // toward the destination project's Allocated total once someone there
        // taps "Material arrived" to confirm it — the same approval step as
        // every other delivery, not a free pass just because it's a transfer.
        await ProjectSiteLog.create({
          project: toProject!._id,
          material: m._id,
          productId: m.productId,
          type: "dispatch",
          quantity: band.quantity,
          ...mark,
          rate: band.rate,
          rateExact: rateText,
          value,
          valueExact: valueText,
          priceBands: [band],
          date,
          deliveryStatus: "in_transit",
          billingType: r.billingType,
          complimentary: r.billingType === "non-billable",
          source: "inventory",
          referenceNo: transferNo,
          stockTransferNo: transferNo,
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
            purchasePrice: band.rate,
            purchasePriceExact: rateText,
            totalValue: 0,
            addedAt: date,
          });
        }
        log.quantity += band.quantity;
        log.quantityToDispatch += band.quantity;
        log.purchasePrice = band.rate;
        log.purchasePriceExact = rateText;
        await log.save();
        // The batch keeps its own cost: it becomes its own lot, never folded into an average.
        await receiveLot({ material: m._id, productId: m.productId, quantity: band.quantity, rate: rateText, referenceNo: transferNo, receivedAt: date });
        await refreshStockValue(m._id);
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
        quantity: band.quantity,
        ...mark,
        rate: band.rate,
        value,
        billingType: r.billingType,
      });
    }
  }
  return { lines, challanNo };
}

/**
 * Moves material from one place to another and generates the transfer document for it.
 * Every line is validated against the sender's actual stock before anything is written,
 * so a rejected line never leaves a partial transfer behind.
 */
export async function createStockTransfer(input: CreateTransferInput, userId: string) {
  const { materialById, fromProject, toProject, resolved, fromLabel, toLabel } = await resolveTransferLines(input);

  const date = input.date ?? new Date();
  const transferNo = await nextTransferNo();
  const { lines, challanNo } = await writeTransferLines(input, materialById, resolved, fromProject, toProject, transferNo, date, userId, fromLabel, toLabel);

  const transfer = await StockTransfer.create({
    transferNo,
    date,
    fromType: input.fromType,
    fromProject: fromProject?._id,
    toType: input.toType,
    toProject: toProject?._id,
    lines,
    totalValue: Number(X.sumTexts(lines.map((l) => l.value))),
    challanNo,
    senderName: input.senderName,
    senderPhone: input.senderPhone,
    receiverName: input.receiverName,
    receiverPhone: input.receiverPhone,
    notes: input.notes,
    createdBy: userId,
  });

  await createAuditLog({
    userId,
    action: "create",
    module: "stock_transfers",
    recordId: transfer._id.toString(),
    newValue: { transferNo, fromType: input.fromType, toType: input.toType, from: fromLabel, to: toLabel, lines: lines.length, challanNo },
  });
  for (const l of lines) {
    const moved = { item: l.material, quantity: l.quantity, userId };
    if (fromProject) await recordMaterialChange({ ...moved, project: fromProject._id, kind: toProject ? "moved" : "returned" });
    if (toProject) await recordMaterialChange({ ...moved, project: toProject._id, kind: "sent", ...(fromProject && { note: "from another project" }) });
  }

  return transfer;
}

/** Tells the projects at either end that a transfer already reported to them was edited or cancelled. */
async function noteTransferChange(transferNo: string, what: "changed" | "cancelled", projects: unknown[], userId: string) {
  for (const project of new Set(projects.filter(Boolean).map(String)))
    await recordChange({ project, kind: "transfer", text: `Stock transfer ${transferNo} ${what}`, userId });
}

/**
 * Checks that undoing this transfer's movements is still safe — nothing
 * downstream (consumption at site, a further dispatch out of inventory) has
 * already drawn on what it moved — without writing anything. Thrown errors
 * name the material so the user knows exactly what's blocking it.
 */
async function assertReversible(transfer: IStockTransfer) {
  for (const line of transfer.lines) {
    if (transfer.toType === "project") {
      const entries = await ProjectSiteLog.find({
        project: transfer.toProject,
        material: line.material,
        type: "dispatch",
        referenceNo: transfer.transferNo,
      }).lean();
      const deliveredQty = entries.filter((e) => e.deliveryStatus === "delivered").reduce((s, e) => s + e.quantity, 0);
      if (deliveredQty > EPS) {
        const { materials } = await computeEconomics({ _id: transfer.toProject! });
        const row =
          materials.find(
            (m) => m.source === "material" && String(m.productId) === String(line.material) && m.billingType === (line.billingType ?? "billable"),
          ) ?? materials.find((m) => m.source === "material" && String(m.productId) === String(line.material));
        const balance = row?.balance ?? 0;
        if (balance < deliveredQty - EPS)
          throw new TransferError(`Can't change this transfer — ${line.name} has already been consumed or moved on at the destination project`);
      }
    } else {
      const log = await InventoryLog.findOne({ material: line.material }).lean();
      const available = log?.quantityToDispatch ?? 0;
      if (available < line.quantity - EPS)
        throw new TransferError(`Can't change this transfer — ${line.name} has already been dispatched onward from inventory`);
    }
  }
}

/** Undoes a transfer's stock movements — the inverse of writeTransferLines. Call only after assertReversible has passed. */
async function reverseTransferEffects(transfer: IStockTransfer) {
  for (const line of transfer.lines) {
    if (transfer.fromType === "project") {
      await ProjectSiteLog.deleteMany({ project: transfer.fromProject, material: line.material, type: "returned", referenceNo: transfer.transferNo });
    } else {
      await InventoryLog.updateOne({ material: line.material }, { $inc: { quantityToDispatch: line.quantity } });
      // Put the batch back at the cost it left with.
      await receiveLot({ material: line.material, productId: line.productId, quantity: line.quantity, rate: line.rate, referenceNo: `${transfer.transferNo} (reversed)` });
      await refreshStockValue(line.material);
    }

    if (transfer.toType === "project") {
      await ProjectSiteLog.deleteMany({ project: transfer.toProject, material: line.material, type: "dispatch", referenceNo: transfer.transferNo });
    } else {
      const log = await InventoryLog.findOne({ material: line.material });
      if (log) {
        log.quantity = Math.max(0, log.quantity - line.quantity);
        log.quantityToDispatch = Math.max(0, log.quantityToDispatch - line.quantity);
        await log.save();
        await consumeLots(line.material, line.quantity, "0");
        await refreshStockValue(line.material);
      }
    }
  }

  // Delete the associated challan if this transfer generated one
  if (transfer.toType === "project" && transfer.challanNo) {
    await Challan.deleteOne({ stockTransferNo: transfer.transferNo });
  }
}

/** Deletes a transfer and reverses its stock movement, as long as nothing downstream already depends on it. */
export async function deleteStockTransfer(id: string, userId: string) {
  const transfer = await StockTransfer.findById(id);
  if (!transfer) throw new TransferError("Transfer not found");

  await assertReversible(transfer);
  await reverseTransferEffects(transfer);
  await StockTransfer.deleteOne({ _id: transfer._id });

  await createAuditLog({
    userId,
    action: "delete",
    module: "stock_transfers",
    recordId: id,
    previousValue: { transferNo: transfer.transferNo, lines: transfer.lines.length, challanNo: transfer.challanNo },
  });
  await noteTransferChange(transfer.transferNo, "cancelled", [transfer.fromProject, transfer.toProject], userId);
}

/**
 * Edits a transfer's materials, quantities or either party. Implemented as
 * an undo-and-redo: the new lines are validated against what the undo will
 * free up *before* anything is written, so a bad edit never leaves the
 * transfer half-reversed.
 */
export async function updateStockTransfer(id: string, input: CreateTransferInput, userId: string) {
  const transfer = await StockTransfer.findById(id);
  if (!transfer) throw new TransferError("Transfer not found");

  await assertReversible(transfer);

  const sameSource =
    transfer.fromType === input.fromType &&
    (input.fromType === "inventory" || String(transfer.fromProject ?? "") === String(input.fromProject ?? ""));
  const freed = new Map<string, number>();
  if (sameSource)
    for (const l of transfer.lines) {
      const k = `${String(l.material)}|${l.billingType ?? "billable"}`;
      freed.set(k, (freed.get(k) ?? 0) + l.quantity);
    }

  const { materialById, fromProject, toProject, resolved, fromLabel, toLabel } = await resolveTransferLines(input, freed);

  const previousProjects = [transfer.fromProject, transfer.toProject];
  // Both the undo and the redo are now known to be valid — perform the writes.
  await reverseTransferEffects(transfer);
  const date = input.date ?? transfer.date;
  const { lines, challanNo } = await writeTransferLines(input, materialById, resolved, fromProject, toProject, transfer.transferNo, date, userId, fromLabel, toLabel);

  transfer.set({
    date,
    fromType: input.fromType,
    fromProject: fromProject?._id,
    toType: input.toType,
    toProject: toProject?._id,
    lines,
    totalValue: Number(X.sumTexts(lines.map((l) => l.value))),
    challanNo,
    senderName: input.senderName,
    senderPhone: input.senderPhone,
    receiverName: input.receiverName,
    receiverPhone: input.receiverPhone,
    notes: input.notes,
  });
  await transfer.save();

  await createAuditLog({
    userId,
    action: "update",
    module: "stock_transfers",
    recordId: transfer._id.toString(),
    newValue: { transferNo: transfer.transferNo, fromType: input.fromType, toType: input.toType, from: fromLabel, to: toLabel, lines: lines.length, challanNo },
  });
  await noteTransferChange(transfer.transferNo, "changed", [...previousProjects, fromProject?._id, toProject?._id], userId);

  return transfer;
}

export async function getStockTransferDetail(id: string) {
  return StockTransfer.findById(id)
    .populate("fromProject", "projectId name location")
    .populate("toProject", "projectId name location")
    .populate("createdBy", "name")
    .lean();
}
