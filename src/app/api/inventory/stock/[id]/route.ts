import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { InventoryLog } from "@/server/models/inventory-log";
import { Material } from "@/server/models/material";
import { StockLot } from "@/server/models/stock-lot";
import { PrimaryOrder } from "@/server/models/primary-order";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { Product } from "@/server/models/product";
import { Vendor } from "@/server/models/vendor";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { Inventory } from "@/server/models/inventory";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { removeForCorrection, restoreForCorrection } from "@/server/services/stock-lots";
import { refreshStockValue, stockValueOf } from "@/server/services/stock-value";
import * as X from "@/lib/exact-money";

/**
 * Everything about one stock line: the material itself, what is on hand,
 * which vendor orders it came from (with rates), and where it has been sent.
 * `id` is the inventory-log id shown in the stock table.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const log = await InventoryLog.findById(id).lean();
  if (!log) return errorResponse("Stock line not found", "NOT_FOUND", 404);
  const material = await Material.findById(log.material).lean();
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  // Vendor invoices point at the SKU master (Product), not at Material, so the two are
  // matched through the shared code (Product.sku = Material.productId) or the exact name.
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const linkedProducts = await Product.find({
    isDeleted: { $ne: true },
    $or: [
      { sku: { $regex: `^${escape(material.productId)}$`, $options: "i" } },
      { name: { $regex: `^${escape(material.name)}$`, $options: "i" } },
    ],
  })
    .select("_id sku")
    .lean<{ _id: mongoose.Types.ObjectId; sku: string }[]>();
  const linkedIds = [...linkedProducts.map((p) => p._id), log.material];

  const [orders, siteLogs, invoices, allVendors] = await Promise.all([
    PrimaryOrder.find({ "lines.material": log.material })
      .populate("vendor", "vendorName contactPerson phone email city gst paymentTerms")
      .populate("project", "projectId name")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
    ProjectSiteLog.find({ material: log.material })
      .populate("project", "projectId name")
      .sort({ date: -1 })
      .lean(),
    VendorInvoice.find({ "lines.product": { $in: linkedIds } })
      .populate("vendor", "vendorName")
      .populate("warehouse", "name")
      .sort({ date: -1 })
      .limit(50)
      .lean(),
    Vendor.find({ isDeleted: { $ne: true } })
      .select("vendorName contactPerson phone email address city state gst paymentTerms productsSupplied notes")
      .lean(),
  ]);

  // Bills raised against a PO that is outside the 50 most recent POs still need their PO number.
  const knownOrders = new Map<string, string>(orders.map((o) => [String(o._id), o.orderNo as string]));
  const missingOrderIds = [
    ...new Set(
      invoices
        .map((inv) => (inv.primaryOrder ? String(inv.primaryOrder) : ""))
        .filter((oid) => oid && !knownOrders.has(oid))
    ),
  ];
  if (missingOrderIds.length) {
    const extra = await PrimaryOrder.find({ _id: { $in: missingOrderIds } })
      .select("orderNo")
      .lean<{ _id: unknown; orderNo: string }[]>();
    for (const o of extra) knownOrders.set(String(o._id), o.orderNo);
  }

  const invoiceRows = invoices.map((inv) => {
    const line = (inv.lines as { product: unknown; quantity: number; rate: number; gstPercent: number }[]).find((l) =>
      linkedIds.some((i) => String(i) === String(l.product))
    )!;
    return {
      invoiceId: String(inv._id),
      invoiceNo: inv.invoiceNo,
      orderId: inv.primaryOrder ? String(inv.primaryOrder) : null,
      orderNo: inv.primaryOrder ? knownOrders.get(String(inv.primaryOrder)) ?? null : null,
      status: inv.status,
      date: inv.date,
      vendor: inv.vendor as unknown as { _id: unknown; vendorName: string } | null,
      warehouse: (inv.warehouse as unknown as { name: string } | null)?.name ?? null,
      quantity: line.quantity,
      rate: line.rate,
      gstPercent: line.gstPercent,
      amount: line.quantity * line.rate * (1 + (line.gstPercent ?? 0) / 100),
    };
  });

  // Vendors whose "products supplied" list mentions this material (by code, name or category).
  const terms = [material.productId, material.name, material.category, material.subCategory, material.sheet]
    .filter((t): t is string => !!t)
    .map((t) => t.toLowerCase());
  const lists = (v: { productsSupplied?: string[] }) =>
    (v.productsSupplied ?? [])
      .flatMap((e) => String(e).split(","))
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.length >= 3)
      .some((e) => terms.some((t) => t === e || t.includes(e) || e.includes(t)));

  const purchases = orders.map((o) => {
    const line = (o.lines as { material: unknown; quantity: number; rate: number; amount: number }[]).find(
      (l) => String(l.material) === String(log.material)
    )!;
    return {
      orderId: String(o._id),
      orderNo: o.orderNo,
      status: o.status,
      destination: o.destination,
      project: o.project ?? null,
      vendor: o.vendor ?? null,
      quantity: line.quantity,
      rate: line.rate,
      amount: line.amount,
      expectedDate: o.expectedDate,
      orderedAt: o.createdAt,
      deliveredAt: o.deliveredAt ?? null,
    };
  });

  type ProjectRef = { _id: unknown; projectId: string; name: string };
  const byProject = new Map<
    string,
    { project: ProjectRef; dispatched: number; inTransit: number; consumed: number; returned: number; lastAt: Date }
  >();
  for (const s of siteLogs) {
    const p = s.project as unknown as ProjectRef | null;
    if (!p) continue;
    const key = String(p._id);
    const row = byProject.get(key) ?? { project: p, dispatched: 0, inTransit: 0, consumed: 0, returned: 0, lastAt: s.date };
    if (s.type === "dispatch") {
      if (s.deliveryStatus === "delivered") row.dispatched += s.quantity;
      else row.inTransit += s.quantity;
    } else if (s.type === "consumed") row.consumed += s.quantity;
    else row.returned += s.quantity;
    if (s.date > row.lastAt) row.lastAt = s.date;
    byProject.set(key, row);
  }

  // FIFO price batches: every lot of this item with what has left it and where it went.
  type BandRef = { lot?: unknown; quantity: number; rate: number; rateExact?: string; referenceNo?: string };
  const lotDocs = await StockLot.find({ material: log.material }).sort({ receivedAt: 1, _id: 1 }).lean();
  const usage = new Map<string, Map<string, { project: unknown; dispatched: number; returned: number }>>();
  for (const sl of siteLogs) {
    if (sl.type === "consumed") continue;
    const proj = sl.project as unknown as ProjectRef | null;
    for (const b of ((sl.priceBands ?? []) as unknown as BandRef[])) {
      if (!b.lot) continue;
      const lotKey = String(b.lot);
      const projKey = proj ? String(proj._id) : "none";
      const perLot = usage.get(lotKey) ?? new Map();
      const row = perLot.get(projKey) ?? { project: proj, dispatched: 0, returned: 0 };
      if (sl.type === "dispatch") row.dispatched += b.quantity;
      else row.returned += b.quantity;
      perLot.set(projKey, row);
      usage.set(lotKey, perLot);
    }
  }
  const lots = lotDocs.map((l) => ({
    _id: String(l._id),
    receivedAt: l.receivedAt,
    referenceNo: l.referenceNo ?? null,
    rate: l.rate,
    rateExact: l.rateExact ?? null,
    quantity: l.quantity,
    remaining: l.remaining,
    issuedTo: [...(usage.get(String(l._id))?.values() ?? [])],
  }));

  const lastPurchase = purchases.find((p) => p.status === "delivered") ?? null;

  // One card per vendor, combining every way this material ties to them.
  type VendorCard = {
    _id: string;
    vendorName: string;
    contactPerson?: string;
    phone?: string;
    email?: string;
    address?: string;
    city?: string;
    state?: string;
    gst?: string;
    paymentTerms?: string;
    listedAsSupplier: boolean;
    orders: number;
    invoices: number;
    totalQty: number;
    lastRate: number | null;
    lastDate: Date | null;
    lowestRate: number | null;
  };
  const cards = new Map<string, VendorCard>();
  const cardFor = (id: string) => {
    const v = allVendors.find((x) => String(x._id) === id);
    if (!v) return null;
    let c = cards.get(id);
    if (!c) {
      c = {
        _id: id,
        vendorName: v.vendorName,
        contactPerson: v.contactPerson,
        phone: v.phone,
        email: v.email,
        address: v.address,
        city: v.city,
        state: v.state,
        gst: v.gst,
        paymentTerms: v.paymentTerms,
        listedAsSupplier: lists(v),
        orders: 0,
        invoices: 0,
        totalQty: 0,
        lastRate: null,
        lastDate: null,
        lowestRate: null,
      };
      cards.set(id, c);
    }
    return c;
  };
  const note = (c: VendorCard, qty: number, rate: number, when: Date) => {
    c.totalQty += qty;
    if (!c.lastDate || when > c.lastDate) {
      c.lastDate = when;
      c.lastRate = rate;
    }
    c.lowestRate = c.lowestRate === null ? rate : Math.min(c.lowestRate, rate);
  };
  for (const v of allVendors) if (lists(v)) cardFor(String(v._id));
  // Quantity purchased counts each lot ONCE: the billed (posted-invoice) qty when
  // the PO has a posted invoice, otherwise the ordered qty. Summing ordered +
  // invoiced double-counted the same goods (e.g. 20 ordered + 20 billed = 40).
  const postedInvoiceOrderIds = new Set(
    invoiceRows.filter((i) => i.status === "posted" && i.orderId).map((i) => String(i.orderId)),
  );
  for (const o of orders) {
    const v = o.vendor as unknown as { _id: unknown } | null;
    const c = v && cardFor(String(v._id));
    const line = purchases.find((p) => p.orderId === String(o._id));
    if (c && line) {
      c.orders += 1;
      if (!postedInvoiceOrderIds.has(String(o._id))) note(c, line.quantity, line.rate, new Date(o.deliveredAt ?? o.createdAt));
    }
  }
  for (const i of invoiceRows) {
    const c = i.vendor && cardFor(String(i.vendor._id));
    if (c) {
      c.invoices += 1;
      if (i.status === "posted") note(c, i.quantity, i.rate, new Date(i.date));
    }
  }
  const vendors = [...cards.values()].sort(
    (a, b) => +(b.lastDate ?? 0) - +(a.lastDate ?? 0) || Number(b.listedAsSupplier) - Number(a.listedAsSupplier)
  );

  const stockText = X.toText(await stockValueOf(log.material, log.quantityToDispatch, log.purchasePriceExact ?? log.purchasePrice));

  return successResponse({
    material,
    stock: {
      id: String(log._id),
      quantity: log.quantity,
      quantityToDispatch: log.quantityToDispatch,
      sentOut: log.quantity - log.quantityToDispatch,
      purchasePrice: log.purchasePrice,
      purchasePriceExact: log.purchasePriceExact ?? String(log.purchasePrice),
      // Value of the stock still in the warehouse: each price batch at its own exact rate. Never quantity × one price.
      totalValue: Number(stockText),
      totalValueExact: stockText,
      availableValue: Number(stockText),
      availableValueExact: stockText,
      addedAt: log.addedAt,
      updatedAt: log.updatedAt,
      note: log.note ?? null,
    },
    lastPurchase,
    purchases,
    invoices: invoiceRows,
    vendors,
    projects: [...byProject.values()].sort((a, b) => +new Date(b.lastAt) - +new Date(a.lastAt)),
    recentMovements: siteLogs.slice(0, 15).map((s) => ({
      _id: String(s._id),
      type: s.type,
      quantity: s.quantity,
      rate: s.rate,
      rateExact: s.rateExact,
      value: s.value,
      valueExact: s.valueExact,
      deliveryStatus: s.deliveryStatus,
      date: s.date,
      note: s.note ?? null,
      project: s.project,
      priceBands: ((s.priceBands ?? []) as unknown as BandRef[]).map((b) => ({
        quantity: b.quantity,
        rate: b.rate,
        rateExact: b.rateExact ?? null,
        referenceNo: b.referenceNo ?? null,
      })),
    })),
    lots,
  });
}

const EPS = 1e-6;

/**
 * Edits the material behind a stock line (name, make, size, unit, reorder
 * level), its purchase rate, and — with the extra "inventory.adjust"
 * permission — the actual quantity on hand (a physical recount, damage, a
 * miscount; anything outside the normal dispatch/add-stock flows).
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.edit")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const log = await InventoryLog.findById(id);
  if (!log) return errorResponse("Stock line not found", "NOT_FOUND", 404);
  const material = await Material.findById(log.material);
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  const body = await req.json();
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : undefined);

  const name = text(body.name);
  if (name !== undefined) {
    if (!name) return errorResponse("Name is required", "VALIDATION_ERROR", 400);
    material.name = name;
  }
  const unit = text(body.unit);
  if (unit !== undefined) {
    if (!unit) return errorResponse("Unit is required", "VALIDATION_ERROR", 400);
    material.unit = unit;
  }
  for (const k of ["make", "modelNo", "size"] as const) {
    const v = text(body[k]);
    if (v !== undefined) material[k] = v;
  }
  // The rate and billing are catalogue terms: correcting a stock line is not enough to change them.
  const canSetTerms = user.permissions.includes("product.edit");
  const billingType = text(body.billingType);
  if (billingType !== undefined) {
    if (billingType !== "billable" && billingType !== "non-billable")
      return errorResponse("Billing type must be billable or non-billable", "VALIDATION_ERROR", 400);
    if (billingType !== (material.billingType ?? "billable") && !canSetTerms)
      return errorResponse("You can't change whether a material is billable", "FORBIDDEN", 403);
    material.billingType = billingType;
  }
  if (body.minStock !== undefined) {
    const n = Number(body.minStock);
    if (!(n >= 0)) return errorResponse("Reorder level cannot be negative", "VALIDATION_ERROR", 400);
    material.minStock = n;
  }

  const previousPrice = log.purchasePrice;
  let rateReason: string | undefined;
  if (body.purchasePrice !== undefined) {
    const p = Number(body.purchasePrice);
    if (!(p >= 0)) return errorResponse("Rate cannot be negative", "VALIDATION_ERROR", 400);
    const changed = Math.abs(p - log.purchasePrice) >= EPS;
    if (changed && !canSetTerms) return errorResponse("You can't change the rate of a material", "FORBIDDEN", 403);
    if (changed) {
      rateReason = text(body.rateReason);
      if (!rateReason) return errorResponse("Add a reason for the rate change", "VALIDATION_ERROR", 400);
    }
    if (canSetTerms) {
      log.purchasePrice = p;
      // The exact price applies to stock added from now on. Lots already on hand keep the cost they were bought at.
      log.purchasePriceExact = X.toText(X.assertStorable(X.exact(String(body.purchasePrice).trim())));
    }
  }

  // Quantity on hand is a separate, higher-privilege field: a physical recount, damage,
  // a miscount. sentOut (what has already left the warehouse) can't be pulled back out
  // of thin air, so a correction can only move the part still sitting here, uncommitted.
  const previousQuantity = log.quantity;
  let quantityDelta: number | undefined;
  let quantityReason: string | undefined;
  let lotAction: (() => Promise<unknown>) | undefined;
  if (body.quantity !== undefined) {
    if (!user.permissions.includes("inventory.adjust")) return errorResponse("Forbidden", "FORBIDDEN", 403);
    const quantity = Number(body.quantity);
    if (!(quantity >= 0)) return errorResponse("Enter the actual quantity on hand", "VALIDATION_ERROR", 400);
    const delta = quantity - log.quantity;
    if (Math.abs(delta) >= EPS) {
      quantityReason = text(body.quantityReason);
      if (!quantityReason) return errorResponse("Add a reason for the quantity change", "VALIDATION_ERROR", 400);
      let sentOut = log.quantity - log.quantityToDispatch;
      // Units held for requirements that have not been dispatched yet are not physically gone.
      // If the real count is below what has truly left, those requirements are turned back into
      // plain requests (no stock held), so they can't be counted a second time later.
      const toConvert: { _id: mongoose.Types.ObjectId; quantity: number; lots: { lot: mongoose.Types.ObjectId; quantity: number }[] }[] = [];
      if (quantity < sentOut - EPS) {
        const held = await ProjectSiteLog.find({
          material: material._id,
          type: "dispatch",
          deliveryStatus: "requested",
          reserved: true,
        })
          .sort({ createdAt: -1 })
          .lean();
        const heldQty = held.reduce((t, e) => t + e.quantity, 0);
        if (quantity < sentOut - heldQty - EPS)
          return errorResponse(
            `Can't go below ${sentOut - heldQty} ${material.unit} — that much has already left inventory for dispatch`,
            "VALIDATION_ERROR",
            400
          );
        let need = sentOut - quantity;
        for (const e of held) {
          if (need <= EPS) break;
          toConvert.push({
            _id: e._id,
            quantity: e.quantity,
            lots: (e.priceBands ?? []).filter((b: { lot?: unknown }) => b.lot).map((b: { lot?: unknown; quantity: number }) => ({ lot: b.lot as mongoose.Types.ObjectId, quantity: b.quantity })),
          });
          need -= e.quantity;
          sentOut -= e.quantity;
        }
      }
      log.quantity = quantity;
      log.quantityToDispatch = quantity - sentOut;
      quantityDelta = delta;
      // Each count change is costed by batch: a decrease takes the oldest lots first (FIFO), exactly
      // like a dispatch; an increase first restores what earlier corrections took, then adds a new lot.
      // Run only after the stock line has saved, so a failed save never leaves lots changed on their own.
      const rate = log.purchasePriceExact ?? log.purchasePrice;
      const reasonText = quantityReason;
      lotAction = async () => {
        // Give the held requirements' cost batches back first, then apply the count change itself.
        for (const e of toConvert) {
          for (const l of e.lots) await StockLot.updateOne({ _id: l.lot }, { $inc: { remaining: l.quantity } });
          await ProjectSiteLog.updateOne({ _id: e._id }, { $set: { reserved: false, priceBands: [] } });
        }
        // Up: first put back what earlier corrections took out, at those lots' own rates;
        // only stock beyond that is new and priced at the current rate. Down: oldest lots first.
        return delta > 0
          ? restoreForCorrection({
              material: material._id,
              productId: material.productId,
              quantity: delta,
              rate,
              referenceNo: `Count correction: ${reasonText}`,
            })
          : removeForCorrection(material._id, -delta);
      };
    }
  }

  try {
    await material.save();
    await log.save();
    if (lotAction) await lotAction();
    await refreshStockValue(material._id);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("E11000"))
      return errorResponse("Another material already has the same name, size, make, model and unit", "DUPLICATE", 409);
    return errorResponse("Could not save the changes", "UPDATE_ERROR", 400);
  }

  await createAuditLog({
    userId: user.id,
    action: quantityDelta !== undefined ? "adjust" : "update",
    module: "materials",
    recordId: material._id.toString(),
    previousValue: { purchasePrice: previousPrice, quantity: previousQuantity },
    newValue: {
      name: material.name,
      purchasePrice: log.purchasePrice,
      minStock: material.minStock,
      billingType: material.billingType,
      ...(rateReason ? { rateReason } : {}),
      ...(quantityDelta !== undefined ? { material: material.productId, quantity: log.quantity, delta: quantityDelta, reason: quantityReason } : {}),
    },
  });

  return successResponse({ ok: true, quantity: log.quantity, quantityToDispatch: log.quantityToDispatch });
}

/** Removes the material behind a stock line from the catalogue (soft delete — it stops showing up, history is kept).
 *  Also removes the associated Inventory record so the overall valuation drops. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.delete")) return errorResponse("Forbidden", "FORBIDDEN", 403);
  if (!mongoose.isValidObjectId(id)) return errorResponse("Not found", "NOT_FOUND", 404);

  const log = await InventoryLog.findById(id).lean();
  if (!log) return errorResponse("Stock line not found", "NOT_FOUND", 404);
  const material = await Material.findById(log.material);
  if (!material) return errorResponse("Material not found", "NOT_FOUND", 404);

  // Guard: if some stock has already left the warehouse, we can't fully delete it.
  // The dispatched quantity (quantity - quantityToDispatch) cannot be undone by a catalogue delete.
  const dispatched = log.quantity - log.quantityToDispatch;
  if (dispatched > 0) {
    return errorResponse(
      `Cannot delete — ${dispatched} ${material.unit} have already been dispatched. ` +
        `Only ${log.quantityToDispatch} ${material.unit} remain in stock.`,
      "VALIDATION_ERROR",
      400
    );
  }

  // Find the Product linked to this Material (by productId/sku)
  const product = await Product.findOne({ sku: material.productId }).lean<{ _id: mongoose.Types.ObjectId } | null>();

  // Delete the InventoryLog (the stock line itself)
  await InventoryLog.deleteOne({ _id: log._id });

  // Remove the Inventory record(s) for this product so stockValuation no longer counts it
  if (product) {
    await Inventory.deleteMany({ product: product._id });
  }

  // Soft-delete the Material (keeps history/audit trail)
  material.isActive = false;
  await material.save();

  await createAuditLog({
    userId: user.id,
    action: "delete",
    module: "materials",
    recordId: material._id.toString(),
    previousValue: { name: material.name, productId: material.productId, quantity: log.quantity, purchasePrice: log.purchasePrice, totalValue: log.totalValue },
  });

  return successResponse({ ok: true, deletedValue: log.totalValue });
}
