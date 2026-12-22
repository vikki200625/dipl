import mongoose from "mongoose";
import { InventoryLog } from "@/server/models/inventory-log";
import { StockLot } from "@/server/models/stock-lot";
import * as X from "@/lib/exact-money";

/**
 * Value of the stock still in the warehouse, exactly: every lot's remaining quantity at that
 * lot's own rate, plus any available stock no lot covers (stock from before lots existed) at the
 * item's stored price. It is never quantity × one price and never an average.
 */
export async function stockValueOf(
  material: mongoose.Types.ObjectId | string,
  available: number,
  legacyPrice: string | number
): Promise<X.Exact> {
  const lots = await StockLot.find({ material, remaining: { $gt: 0 } })
    .select("remaining rate rateExact")
    .lean<{ remaining: number; rate: number; rateExact?: string }[]>();
  let value = X.exact(0);
  let lotQty = X.exact(0);
  for (const lot of lots) {
    const q = X.exact(lot.remaining);
    value = X.add(value, X.mul(q, X.exact(lot.rateExact ?? lot.rate)));
    lotQty = X.add(lotQty, q);
  }
  const uncovered = X.sub(X.exact(Math.max(0, available)), lotQty);
  if (X.cmp(uncovered, X.exact(0)) > 0) value = X.add(value, X.mul(uncovered, X.exact(legacyPrice)));
  return value;
}

/** Recomputes and stores the stock line's value from its lots. Call after any lot or quantity change. */
export async function refreshStockValue(material: mongoose.Types.ObjectId | string): Promise<string | undefined> {
  const log = await InventoryLog.findOne({ material }).select("quantityToDispatch purchasePrice purchasePriceExact");
  if (!log) return undefined;
  const value = await stockValueOf(material, log.quantityToDispatch, log.purchasePriceExact ?? log.purchasePrice);
  const text = X.toText(value);
  await InventoryLog.updateOne({ _id: log._id }, { $set: { totalValue: X.toNumber(value), totalValueExact: text } });
  return text;
}
