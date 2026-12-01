import mongoose from "mongoose";
import { BundleInstance, BundleType, type IBundleComponent } from "@/server/models/bundle";
import { Inventory } from "@/server/models/inventory";
import { Product } from "@/server/models/product";
import { Site } from "@/server/models/site";
import { recordMovement, MovementError } from "@/server/services/movements";
import { nextBundleNo } from "@/server/services/order-no";

export async function dispatchBundle(input: { bundleType: string; units: number; warehouse: string; project: string; userId: string }) {
  const type = await BundleType.findOne({ _id: input.bundleType, isDeleted: { $ne: true } }).lean<{
    code: string;
    components: { product: mongoose.Types.ObjectId; quantity: number }[];
  }>();
  if (!type) throw new MovementError("Bundle type not found", "NOT_FOUND");
  if (!(Number.isInteger(input.units) && input.units > 0)) throw new MovementError("Units must be a whole number above zero", "VALIDATION_ERROR");

  const need = type.components.map((c) => ({ product: String(c.product), quantity: c.quantity * input.units }));
  const [stock, products, site] = await Promise.all([
    Inventory.find({ warehouse: input.warehouse, product: { $in: need.map((n) => n.product) } }).lean<{ product: unknown; quantity: number }[]>(),
    Product.find({ _id: { $in: need.map((n) => n.product) } }).select("sku purchasePrice").lean<{ _id: unknown; sku: string; purchasePrice?: number }[]>(),
    Site.findOne({ project: input.project, isDeleted: { $ne: true } }).select("_id").lean<{ _id: unknown }>(),
  ]);
  const short = need.filter((n) => (stock.find((s) => String(s.product) === n.product)?.quantity ?? 0) < n.quantity);
  if (short.length) {
    const skus = short.map((s) => products.find((p) => String(p._id) === s.product)?.sku ?? s.product).join(", ");
    throw new MovementError(`Not enough stock in this warehouse for: ${skus}`, "INSUFFICIENT_STOCK");
  }

  const number = await nextBundleNo();
  const instanceId = new mongoose.Types.ObjectId();

  const components: IBundleComponent[] = need.map((n) => ({
    product: new mongoose.Types.ObjectId(n.product),
    quantity: n.quantity,
    rate: products.find((p) => String(p._id) === n.product)?.purchasePrice ?? 0,
    consumed: 0,
    returned: 0,
  }));

  // Create the instance before issuing any stock so a mid-loop failure below always
  // leaves a record of what was (and wasn't) actually dispatched — never a silent stock loss.
  const instance = await BundleInstance.create({
    _id: instanceId,
    number,
    bundleType: input.bundleType,
    units: input.units,
    warehouse: input.warehouse,
    project: input.project,
    site: site?._id,
    status: "dispatching",
    components,
    dispatchedAt: new Date(),
    createdBy: input.userId,
  });

  try {
    for (const n of need) {
      await recordMovement({
        type: "site_issue",
        product: n.product,
        warehouse: input.warehouse,
        quantity: n.quantity,
        project: input.project,
        site: site ? String(site._id) : undefined,
        referenceType: "Bundle",
        referenceId: String(instanceId),
        notes: `Bundle ${number} (${type.code})`,
        userId: input.userId,
      });
    }
  } catch (err) {
    // Some components may already have had stock issued; the instance stays as the
    // auditable record of exactly that partial state instead of disappearing.
    await BundleInstance.updateOne({ _id: instanceId }, { $set: { status: "failed" } });
    throw err;
  }

  instance.status = "at_site";
  await instance.save();
  return instance;
}

export async function settleBundle(id: string, lines: { product: string; consumed: number; returned: number }[], userId: string) {
  const inst = await BundleInstance.findById(id);
  if (!inst) throw new MovementError("Bundle not found", "NOT_FOUND");
  if (inst.status === "closed") throw new MovementError("This bundle is already closed", "INVALID_STATE");

  // Merge multiple lines for the same product before validating — otherwise two lines
  // each individually within the component's remaining quantity could together exceed it.
  const merged = new Map<string, { product: string; consumed: number; returned: number }>();
  for (const l of lines) {
    const prev = merged.get(l.product) ?? { product: l.product, consumed: 0, returned: 0 };
    prev.consumed += Number(l.consumed) || 0;
    prev.returned += Number(l.returned) || 0;
    merged.set(l.product, prev);
  }
  lines = [...merged.values()];

  for (const l of lines) {
    const comp = (inst.components as IBundleComponent[]).find((c) => String(c.product) === l.product);
    if (!comp) throw new MovementError("Component not part of this bundle", "VALIDATION_ERROR");
    const consumed = Number(l.consumed) || 0;
    const returned = Number(l.returned) || 0;
    if (consumed < 0 || returned < 0) throw new MovementError("Quantities cannot be negative", "VALIDATION_ERROR");
    if (comp.consumed + comp.returned + consumed + returned > comp.quantity)
      throw new MovementError("More settled than the bundle holds for a component", "VALIDATION_ERROR");
  }

  // Apply the settlement to an in-memory copy of the components first.
  const components = (inst.components as IBundleComponent[]).map((c) => ({ ...c }));
  for (const l of lines) {
    const comp = components.find((c) => String(c.product) === l.product)!;
    comp.consumed += Number(l.consumed) || 0;
    comp.returned += Number(l.returned) || 0;
  }
  const closed = components.every((c) => c.consumed + c.returned >= c.quantity);

  // Claim the new component totals atomically, guarded by the version this read came
  // from — BEFORE running any stock/ledger movement. If a concurrent settle beat us to
  // it, this fails with nothing written to the ledger yet, so a client retry can't
  // double-apply movements the way a save-after-movements order would under a race.
  const claimed = await BundleInstance.findOneAndUpdate(
    { _id: inst._id, __v: inst.__v },
    {
      $set: {
        components,
        ...(closed ? { status: "closed", closedAt: new Date() } : {}),
      },
      $inc: { __v: 1 },
    },
    { new: true }
  );
  if (!claimed)
    throw new MovementError("This bundle was just updated by another request — reload and try again", "CONFLICT");

  for (const l of lines) {
    const base = {
      product: l.product,
      warehouse: String(inst.warehouse),
      project: String(inst.project),
      site: inst.site ? String(inst.site) : undefined,
      referenceType: "Bundle",
      referenceId: String(inst._id),
      userId,
    };
    if (Number(l.consumed) > 0) {
      await recordMovement({ ...base, type: "consumed", quantity: Number(l.consumed), notes: `Bundle ${inst.number} consumed` });
    }
    if (Number(l.returned) > 0) {
      await recordMovement({ ...base, type: "site_return", quantity: Number(l.returned), notes: `Bundle ${inst.number} returned` });
    }
  }

  return claimed;
}
