import mongoose from "mongoose";
import { VendorInvoice } from "@/server/models/vendor-invoice";

const EPS = 1e-6;

interface OrderLike {
  _id: unknown;
  lines?: { lineId?: string; quantity?: number; receivedQty?: number }[];
}

export interface BillStatus {
  /** Goods have been received that no captured bill covers yet. */
  pending: boolean;
  /** Units received so far / units covered by bills, summed over the order's lines. */
  receivedQty: number;
  billedQty: number;
  billCount: number;
}

/**
 * Is a bill still owed for what has been received on each order?
 *  - nothing received yet: no (a bill can arrive before the goods, that is fine)
 *  - goods received and no bill captured: yes
 *  - bills captured with item lines: yes while any line has more received than billed
 *  - a bill captured without item lines (a total only): covered
 * An order can carry several bills (one per delivery); they are added together per line.
 */
export async function billStatusFor(orders: OrderLike[]): Promise<Map<string, BillStatus>> {
  const out = new Map<string, BillStatus>();
  const ids = orders.map((o) => o._id).filter((id) => mongoose.isValidObjectId(id as string));
  const invoices = ids.length
    ? await VendorInvoice.find({ primaryOrder: { $in: ids } })
        .select("primaryOrder lines.primaryOrderLine lines.quantity")
        .lean<{ primaryOrder: unknown; lines?: { primaryOrderLine?: string; quantity?: number }[] }[]>()
    : [];
  const byOrder = new Map<string, typeof invoices>();
  for (const inv of invoices) {
    const k = String(inv.primaryOrder);
    byOrder.set(k, [...(byOrder.get(k) ?? []), inv]);
  }

  for (const o of orders) {
    const key = String(o._id);
    const lines = o.lines ?? [];
    const receivedQty = lines.reduce((s, l) => s + (l.receivedQty ?? 0), 0);
    const invs = byOrder.get(key) ?? [];
    const billedByLine = new Map<string, number>();
    let anyLines = false;
    for (const inv of invs)
      for (const l of inv.lines ?? []) {
        anyLines = true;
        if (l.primaryOrderLine) billedByLine.set(l.primaryOrderLine, (billedByLine.get(l.primaryOrderLine) ?? 0) + (Number(l.quantity) || 0));
      }
    const billedQty = [...billedByLine.values()].reduce((s, n) => s + n, 0);

    let pending = false;
    if (receivedQty > EPS) {
      if (invs.length === 0) pending = true;
      else if (anyLines) pending = lines.some((l) => (l.receivedQty ?? 0) > (billedByLine.get(l.lineId ?? "") ?? 0) + EPS);
    }
    out.set(key, { pending, receivedQty, billedQty, billCount: invs.length });
  }
  return out;
}
