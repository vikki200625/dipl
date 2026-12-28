import { reconcilePo, type PoLineResult } from "@/lib/po-reconcile";

/** The parts of a PO line the delivery dialog needs. */
export interface DeliveryLine {
  lineId?: string;
  material?: string;
  name: string;
  unit?: string;
  quantity: number;
  pieces?: number;
  receivedQty?: number;
  rate?: number;
}

/** One line read from (or typed for) the supplier's bill. */
export interface BillLine {
  productId?: string;
  description?: string;
  quantity: number;
  rate: number;
  gstPercent: number;
  /** Catalogue name it was matched to, when that item is not on this order. */
  matchedName?: string;
  matchKind?: string;
}

export type BillMode = "pdf" | "manual" | "later";

export interface BillDraft {
  mode: BillMode;
  invoiceNo: string;
  billDate: string;
  /** Lines read from the PDF (empty in manual mode). */
  lines: BillLine[];
  fileName?: string;
  warnings: string[];
  /** Kept on the saved bill, e.g. freight that is not one of the items. */
  notes?: string;
}

export const emptyBill = (mode: BillMode = "pdf"): BillDraft => ({ mode, invoiceNo: "", billDate: "", lines: [], warnings: [] });

export const lineKey = (l: DeliveryLine, i: number) => l.lineId ?? `${l.material ?? l.name}-${i}`;
export const outstanding = (l: DeliveryLine) => Math.max(0, (l.quantity ?? 0) - (l.receivedQty ?? 0));

/**
 * Split the bill's quantities over the order's lines: per line, how much the bill sends (capped at what is
 * still outstanding, in PO order). This is what "Receiving now" is filled with after a PDF is read.
 */
export function allocateBill(order: DeliveryLine[], bill: BillLine[]) {
  const result = reconcilePo(
    order.map((l, i) => ({
      key: lineKey(l, i),
      productId: l.material ?? "",
      name: l.name,
      ordered: l.quantity,
      remainingBefore: outstanding(l),
    })),
    bill.map((b) => ({ productId: b.productId, quantity: b.quantity }))
  );
  const byKey = new Map<string, PoLineResult>(result.rows.map((r) => [r.key, r]));
  return { byKey, result, notOnOrder: result.unlinked.length + result.noItem.length };
}

/**
 * The lines to store on the bill. A PDF's own lines are used (only items that are on this order — anything
 * else cannot be stored against it); a typed bill is built from what is being received, at the PO rate, since
 * the bill's rates match the PO.
 */
export function invoiceLinesFor(opts: {
  mode: BillMode;
  bill: BillLine[];
  order: DeliveryLine[];
  /** Quantity per order line key that this bill covers (typed bill). */
  coverQty: Record<string, number>;
  gstPercent: number;
}) {
  const onOrder = new Set(opts.order.map((l) => l.material).filter(Boolean) as string[]);
  if (opts.mode === "pdf" && opts.bill.length) {
    return opts.bill
      .filter((b) => b.productId && onOrder.has(b.productId) && b.quantity > 0)
      .map((b) => ({ product: b.productId, quantity: b.quantity, rate: b.rate, gstPercent: b.gstPercent, billText: b.description }));
  }
  return opts.order
    .map((l, i) => ({ l, qty: opts.coverQty[lineKey(l, i)] ?? 0 }))
    .filter((x) => x.qty > 1e-6 && x.l.material)
    .map((x) => ({
      product: x.l.material,
      quantity: x.qty,
      rate: x.l.rate ?? 0,
      gstPercent: opts.gstPercent,
      primaryOrderLine: x.l.lineId,
    }));
}
