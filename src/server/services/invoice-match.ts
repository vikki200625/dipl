import { Vendor } from "@/server/models/vendor";
import { PurchaseOrder, type IPoLine } from "@/server/models/purchase-order";
import { PrimaryOrder, type IPrimaryOrderLine } from "@/server/models/primary-order";
import "@/server/models/project"; // registers Project for populate
import { Product } from "@/server/models/product";
import { Material } from "@/server/models/material";
import { VendorInvoice } from "@/server/models/vendor-invoice";
import { ItemAlias } from "@/server/models/item-alias";
import { reconcilePo, type PoLineStatus } from "@/lib/po-reconcile";
import { samePoRef } from "./invoice-header";
import { aiMatchLines } from "./invoice-ai";
import { aiConfigured } from "./ai-client";
import { buildRanker, coverage, itemText, metalConflict, normText, sizeConflict, twinKey, type CatalogueItem } from "./item-similarity";
import { typeConflict } from "./item-type";
import type { ParsedInvoice, ParsedInvoiceLine } from "./invoice-pdf";

/**
 * Ties a read bill to the supplier, the purchase order and the catalogue, and works out what the PO is
 * still short of. Nothing is written here except learnAliases, which runs on lines a person confirmed.
 */

export interface ItemSuggestion {
  productId: string;
  sku: string;
  name: string;
  size?: string;
  unit?: string;
}

export interface MatchedInvoiceLine extends ParsedInvoiceLine {
  productId?: string; // catalogue _id when matched
  itemModel?: "Product" | "Material";
  sku?: string;
  matchedName?: string;
  matchedSize?: string;
  /** How it was matched. "ai", "model" and "fuzzy" are judgements a person should check. */
  matchKind?: "alias" | "po" | "exact" | "ai" | "model" | "fuzzy" | "none";
  /** When nothing in the catalogue is this item: the closest ones, best first. */
  suggestions?: ItemSuggestion[];
}

export interface PoShortageLine {
  sku?: string;
  name: string;
  ordered: number;
  remainingBefore: number;
  invoicedQty: number; // quantity this bill sends against the line
  shortQty: number; // still outstanding after this bill (remainingBefore - invoicedQty, min 0)
  excessQty: number; // billed beyond the outstanding balance
  status?: PoLineStatus; // not_sent | partial | full | already_complete
}

export interface InvoiceMatch {
  vendor?: { _id: string; vendorName: string };
  purchaseOrder?: { _id: string; poNumber: string; source: "purchase" | "primary"; destination?: string; projectName?: string };
  /** The matched PO's lines in picker shape, so the capture form can select it straight away. */
  poLines: { lineId?: string; productId: string; sku?: string; name: string; quantity: number; receivedQty: number; rate: number }[];
  lines: MatchedInvoiceLine[];
  shortage: PoShortageLine[];
  shortItemCount: number;
  /** Things worth knowing that are not problems. */
  notes: string[];
  /** Real risks found while matching, e.g. the bill belongs to another order. */
  matchWarnings: string[];
  /** Whether the PO comparison can be trusted as-is; `issues` lists everything that stops it. */
  reconciliation?: { verified: boolean; issues: string[] };
}

/** The key a bill's wording is remembered under (same normalisation the matcher uses). */
export const aliasKeyOf = normText;

/** Remember what this supplier's bill called each item, from lines a person confirmed. Never throws. */
export async function learnAliases(
  vendor: string,
  lines: { product?: string; itemModel: "Product" | "Material"; billText?: string }[]
) {
  try {
    for (const l of lines) {
      const text = typeof l.billText === "string" ? l.billText.trim().slice(0, 300) : "";
      const key = aliasKeyOf(text);
      if (!key || !l.product) continue;
      await ItemAlias.updateOne(
        { vendor, aliasKey: key },
        { $set: { billText: text, item: l.product, itemModel: l.itemModel, lastUsedAt: new Date() }, $inc: { uses: 1 } },
        { upsert: true }
      );
    }
  } catch {
    // Learning is a convenience; a failure must never block saving the invoice.
  }
}

/** Strip the supplier's own leading item code ("SI0005430-RAVEL …") so names compare with the catalogue. */
const cleanDescription = (desc: string) => desc.replace(/^\s*[A-Z]{1,4}\d{4,}[\-\s]*/i, "").replace(/\s+/g, " ").trim();

function modelTokens(desc: string): string[] {
  const found = desc.toUpperCase().match(/[A-Z]{2,}-?\d{2,}[A-Z0-9\-]*/g) ?? [];
  return [...new Set(found.map((t) => t.replace(/^-+|-+$/g, "")))].filter((t) => t.length >= 4);
}

/** Letters changed, added or dropped between two names (scans turn MICRO into MIGRO). */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

async function findVendor(sellerName?: string): Promise<InvoiceMatch["vendor"]> {
  const want = normText(sellerName ?? "");
  if (!want) return undefined;
  const vendors = await Vendor.find({}).select("vendorName").lean<{ _id: unknown; vendorName: string }[]>();
  const named = vendors.map((v) => ({ v, n: normText(v.vendorName) })).filter((x) => x.n);
  const hit =
    named.find((x) => x.n === want) ??
    named.find((x) => x.n.length >= 5 && (want.includes(x.n) || x.n.includes(want))) ??
    named.find((x) => x.n.length >= 10 && editDistance(x.n, want) <= 2);
  return hit && { _id: String(hit.v._id), vendorName: hit.v.vendorName };
}

type PoLine = InvoiceMatch["poLines"][number];
interface FoundPo {
  po: NonNullable<InvoiceMatch["purchaseOrder"]>;
  vendorId: string;
  lines: PoLine[];
}

/** The order to compare against: the one the user opened when given, else the one the bill names. */
async function findOrder(orderId: string | undefined, ref: string | undefined): Promise<FoundPo | undefined> {
  if (!orderId && !ref) return undefined;
  const live = { isDeleted: { $ne: true } };
  const primaries = await PrimaryOrder.find(orderId ? { _id: orderId, ...live } : live)
    .select("orderNo vendor destination project lines")
    .populate("project", "name")
    .lean();
  const p = orderId ? primaries[0] : primaries.find((o) => samePoRef(o.orderNo, ref!));
  if (p) {
    // Already billed against this PO (an order can carry several invoices).
    const billed = new Map<string, number>();
    const invs = await VendorInvoice.find({ primaryOrder: p._id }).select("lines").lean();
    for (const inv of invs)
      for (const l of inv.lines ?? [])
        if (l.primaryOrderLine) billed.set(l.primaryOrderLine, (billed.get(l.primaryOrderLine) ?? 0) + (Number(l.quantity) || 0));
    return {
      po: { _id: String(p._id), poNumber: p.orderNo, source: "primary", destination: p.destination, projectName: (p.project as { name?: string } | null)?.name },
      vendorId: String(p.vendor),
      lines: (p.lines ?? []).map((l: IPrimaryOrderLine) => ({
        lineId: l.lineId,
        productId: String(l.material),
        sku: l.productId,
        name: l.name,
        quantity: l.quantity,
        receivedQty: Math.min(l.quantity, billed.get(l.lineId) ?? 0),
        rate: l.rate,
      })),
    };
  }
  const pos = await PurchaseOrder.find(orderId ? { _id: orderId } : {}).select("poNumber vendor lines").lean();
  const hit = orderId ? pos[0] : pos.find((o) => samePoRef(o.poNumber, ref!));
  if (!hit) return undefined;
  return {
    po: { _id: String(hit._id), poNumber: hit.poNumber, source: "purchase" },
    vendorId: String(hit.vendor),
    lines: (hit.lines ?? []).map((l: IPoLine) => ({ productId: String(l.product), name: "", quantity: l.quantity, receivedQty: l.receivedQty ?? 0, rate: l.rate })),
  };
}

async function loadCatalogue(): Promise<CatalogueItem[]> {
  const [materials, products] = await Promise.all([
    Material.find({ isActive: { $ne: false } }).select("productId name modelNo make size unit").lean(),
    Product.find({ isDeleted: { $ne: true } }).select("sku name modelNumber brand unit").lean(),
  ]);
  return [
    ...materials.map((m) => ({ _id: String(m._id), sku: m.productId, name: m.name, size: m.size, make: m.make, modelNo: m.modelNo, unit: m.unit, itemModel: "Material" as const })),
    ...products.map((p) => ({ _id: String(p._id), sku: p.sku, name: p.name, make: p.brand, modelNo: p.modelNumber, unit: p.unit, itemModel: "Product" as const })),
  ];
}

/** The one item with this wording. The same name in several sizes is ambiguous, so it is no match. */
function uniqueByText(items: CatalogueItem[], description: string): CatalogueItem | undefined {
  // Spacing is ignored: "32 MM" and "32MM" are the same wording.
  const squash = (t: string) => normText(t).replace(/ /g, "");
  const want = squash(description);
  const pool = items.filter((i) => !sizeConflict(description, itemText(i)) && !metalConflict(description, i));
  const full = pool.filter((i) => squash(`${i.name} ${i.size ?? ""}`) === want);
  if (full.length === 1) return full[0];
  const named = pool.filter((i) => squash(i.name) === want);
  return named.length === 1 ? named[0] : undefined;
}

/** The AI's closest items plus the best word-and-size matches; the same kind of item always comes first. */
const withLocal = (ai: CatalogueItem[], local: CatalogueItem[], description: string) => {
  const all = [...new Map([...ai.slice(0, 1), ...local, ...ai.slice(1)].map((i) => [i._id, i])).values()];
  const other = (i: CatalogueItem) => Number(typeConflict(description, i.name));
  return all.sort((a, b) => other(a) - other(b)).slice(0, 3);
};

/**
 * One entry per product. The inventory holds many items twice under two codes; without this a bill line would
 * land on either at random. The copy on this order wins, else the one entered first, so it is the same every time.
 */
function withoutTwins(catalogue: CatalogueItem[], onOrder: Set<string>): { items: CatalogueItem[]; twinsOf: Map<string, CatalogueItem[]> } {
  const groups = new Map<string, CatalogueItem[]>();
  for (const c of catalogue) groups.set(twinKey(c), [...(groups.get(twinKey(c)) ?? []), c]);
  const twinsOf = new Map<string, CatalogueItem[]>();
  const items = [...groups.values()].map((g) => {
    const keep = g.find((c) => onOrder.has(c._id)) ?? [...g].sort((a, b) => a._id.localeCompare(b._id))[0];
    if (g.length > 1) twinsOf.set(keep._id, g.filter((c) => c !== keep));
    return keep;
  });
  return { items, twinsOf };
}

type Found = { item?: CatalogueItem; kind: NonNullable<MatchedInvoiceLine["matchKind"]>; closest: CatalogueItem[] };

/**
 * Match every line. Certain answers first (wording a person confirmed before, the PO's own wording, the exact
 * name); the AI judges the rest from a shortlist; without the AI, model number and word overlap are used.
 */
async function matchLines(descs: string[], catalogue: CatalogueItem[], byId: Map<string, CatalogueItem>, onOrder: Set<string>, vendorId: string | undefined, deadline: number): Promise<Found[]> {
  const orderItems = catalogue.filter((c) => onOrder.has(c._id));
  const aliasRows = vendorId ? await ItemAlias.find({ vendor: vendorId }).select("aliasKey item").lean<{ aliasKey: string; item: unknown }[]>() : [];
  const aliasByKey = new Map(aliasRows.map((a) => [a.aliasKey, byId.get(String(a.item))]));

  const found: (Found | undefined)[] = descs.map((desc) => {
    const alias = aliasByKey.get(aliasKeyOf(desc));
    if (alias) return { item: alias, kind: "alias", closest: [] };
    const po = uniqueByText(orderItems, desc);
    if (po) return { item: po, kind: "po", closest: [] };
    const exact = uniqueByText(catalogue, desc);
    return exact && { item: exact, kind: "exact", closest: [] };
  });

  const open = descs.map((description, index) => ({ description, index })).filter((l) => !found[l.index]);
  if (!open.length) return found as Found[];
  const rankAll = buildRanker(catalogue);
  const rankOrder = buildRanker(orderItems);
  // A long bill gets a shorter list per line, to stay inside the free tier's tokens per minute.
  const per = open.length > 8 ? 6 : 10;
  const shortlisted = open.map((l) => {
    const near = [...rankOrder(l.description, 4, 0.05), ...rankAll(l.description, per)];
    return { ...l, shortlist: [...new Map(near.map((i) => [i._id, i])).values()] };
  });
  const judged = await aiMatchLines(shortlisted, onOrder, deadline);

  for (const l of shortlisted) {
    const ai = judged.get(l.index);
    if (ai) {
      found[l.index] = ai.same ? { item: ai.same, kind: "ai", closest: [] } : { kind: "none", closest: withLocal(ai.closest, rankAll(l.description, 2), l.description) };
      continue;
    }
    const model = modelTokens(l.description)
      .map(normText)
      .map((t) => catalogue.find((c) => normText(c.modelNo ?? "") === t || normText(c.name).includes(t)))
      .find((c) => c && !sizeConflict(l.description, itemText(c)) && !metalConflict(l.description, c) && !typeConflict(l.description, c.name));
    if (model) {
      found[l.index] = { item: model, kind: "model", closest: [] };
      continue;
    }
    const scored = l.shortlist.map((item) => ({ item, s: coverage(item, l.description) })).sort((a, b) => b.s - a.s);
    const clear = scored[0]?.s >= 0.6 && scored[0].s - (scored[1]?.s ?? 0) >= 0.15;
    found[l.index] = clear ? { item: scored[0].item, kind: "fuzzy", closest: [] } : { kind: "none", closest: rankAll(l.description, 3) };
  }
  return found as Found[];
}

export async function matchParsedInvoice(parsed: ParsedInvoice, opts: { orderId?: string; deadline: number }): Promise<InvoiceMatch> {
  const [named, seller, catalogue] = await Promise.all([findOrder(opts.orderId, parsed.customerRefNo), findVendor(parsed.sellerName), loadCatalogue()]);
  const byId = new Map(catalogue.map((c) => [c._id, c]));
  const notes: string[] = [];
  const matchWarnings: string[] = [];

  // A number on the bill can equal another supplier's order by chance; that order is never picked by itself.
  const foreign = !opts.orderId && named && seller && named.vendorId !== seller._id ? named : undefined;
  const order = foreign ? undefined : named;
  if (foreign) matchWarnings.push(`The bill prints PO ${parsed.customerRefNo}, but our order ${foreign.po.poNumber} is with a different supplier than ${seller!.vendorName}. Pick the right PO yourself.`);

  // An order the user opened decides the supplier; the name printed on the bill is only a cross-check.
  let vendor = seller;
  if (order && (opts.orderId || !seller)) {
    const v = await Vendor.findById(order.vendorId).select("vendorName").lean<{ _id: unknown; vendorName: string }>();
    if (v) {
      vendor = { _id: String(v._id), vendorName: v.vendorName };
      if (seller && seller._id !== vendor._id) matchWarnings.push(`This bill looks like it is from ${seller.vendorName}, but the order is with ${v.vendorName}.`);
    }
  }
  if (opts.orderId && order && parsed.customerRefNo && !samePoRef(parsed.customerRefNo, order.po.poNumber)) {
    const other = await findOrder(undefined, parsed.customerRefNo);
    // Suppliers often print their own or an old reference. Only another real order of ours is worth a warning.
    if (other) matchWarnings.push(`The bill names our order ${other.po.poNumber}, but you have ${order.po.poNumber} open. Check it is the right bill.`);
    else notes.push(`The bill prints PO ${parsed.customerRefNo}; it will be saved against ${order.po.poNumber}.`);
  }
  if (parsed.sellerName && !vendor) notes.push(`${parsed.sellerName} is not in the vendor list. Pick the supplier, or add them first.`);
  if (vendor && parsed.invoiceNo && (await VendorInvoice.exists({ vendor: vendor._id, invoiceNo: parsed.invoiceNo })))
    matchWarnings.push(`Bill ${parsed.invoiceNo} from ${vendor.vendorName} is already captured.`);
  if (parsed.charges?.length)
    notes.push(`Not included in the items: ${parsed.charges.map((c) => `${c.name} ₹${c.amount.toLocaleString("en-IN")}`).join(", ")}.`);
  if (!(await aiConfigured())) notes.push("AI matching is off, so only known wordings are matched.");

  const poLines = order?.lines ?? [];
  for (const l of poLines) {
    l.name ||= byId.get(l.productId)?.name ?? "";
    l.sku ??= byId.get(l.productId)?.sku;
  }

  const descs = parsed.lines.map((l) => cleanDescription(l.description));
  const onOrder = new Set(poLines.map((l) => l.productId));
  const { items, twinsOf } = withoutTwins(catalogue, onOrder);
  const found = await matchLines(descs, items, byId, onOrder, vendor?._id, opts.deadline);
  const doubled = [...new Map(found.flatMap((f) => (f.item && f.kind !== "alias" && twinsOf.has(f.item._id) ? [[f.item._id, f.item] as const] : []))).values()].filter((i) => !onOrder.has(i._id));
  if (doubled.length)
    notes.push(`In the inventory under two codes, first one used: ${doubled.map((i) => `${i.sku} (also ${twinsOf.get(i._id)!.map((t) => t.sku).join(", ")})`).join("; ")}.`);

  const lines: MatchedInvoiceLine[] = parsed.lines.map((l, i) => {
    const { item, kind, closest } = found[i];
    return {
      ...l,
      description: descs[i],
      productId: item?._id,
      itemModel: item?.itemModel,
      sku: item?.sku,
      matchedName: item?.name,
      matchedSize: item?.size,
      matchKind: kind,
      suggestions: closest.length ? closest.map((c) => ({ productId: c._id, sku: c.sku, name: c.name, size: c.size, unit: c.unit })) : undefined,
    };
  });

  const base = { vendor, purchaseOrder: order?.po, poLines, lines, notes, matchWarnings };
  if (!order) return { ...base, shortage: [], shortItemCount: 0 };

  // Every bill line goes against the PO lines for its own item, in PO order, never past their balance.
  const recon = reconcilePo(
    poLines.map((l) => ({ key: l.lineId ?? l.productId, productId: l.productId, sku: l.sku, name: l.name, ordered: l.quantity, remainingBefore: Math.max(0, l.quantity - l.receivedQty) })),
    lines.map((l) => ({ productId: l.productId, quantity: l.quantity }))
  );
  const shortage: PoShortageLine[] = recon.rows.map((r) => ({
    sku: r.sku,
    name: r.name,
    ordered: r.ordered,
    remainingBefore: r.remainingBefore,
    invoicedQty: r.billedQty,
    shortQty: r.remainingAfter,
    excessQty: r.excessQty,
    status: r.status,
  }));

  // Anything the PO comparison cannot account for is listed, so nothing reads as "verified" by accident.
  const issues: string[] = [];
  if (recon.noItem.length) issues.push(`${recon.noItem.length} bill line(s) have no item picked — pick the item so the PO status is complete.`);
  if (recon.unlinked.length)
    issues.push(`${recon.unlinked.length} bill line(s) are for items not on PO ${order.po.poNumber}: ${recon.unlinked.map((i) => lines[i].description.slice(0, 40)).join("; ")}`);
  if (recon.badQty.length) issues.push(`${recon.badQty.length} bill line(s) have a zero or unreadable quantity.`);
  for (const r of recon.rows) if (r.excessQty > 0) issues.push(`${r.name || r.sku || "An item"} is billed ${r.excessQty} over the PO balance.`);
  if (parsed.warnings?.length) issues.push("The bill's own cross-checks flagged problems (see warnings above).");

  return { ...base, shortage, shortItemCount: shortage.filter((s) => s.shortQty > 0).length, reconciliation: { verified: issues.length === 0, issues } };
}
