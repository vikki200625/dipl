import type mongoose from "mongoose";
import { InventoryLog } from "@/server/models/inventory-log";
import { receiveLot } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import * as X from "@/lib/exact-money";

/**
 * Put received goods into the godown: raise the item's stock, record what this batch cost as its own
 * price lot, and refresh the stock value. Used by PO deliveries and by bills that have no PO.
 */
export async function receiveIntoStock(input: {
  material: mongoose.Types.ObjectId;
  productId: string;
  /** Sheet for the item's stock line, used only when it does not have one yet. */
  sheet: string;
  quantity: number;
  rate: number;
  referenceNo: string;
  vendor?: mongoose.Types.ObjectId;
  receivedAt: Date;
}) {
  // The item's price is the latest receipt's exact rate — never a blend of everything held.
  // What each batch cost lives on its own lot.
  const price = { purchasePrice: input.rate, purchasePriceExact: X.toText(X.assertStorable(X.exact(input.rate))), addedAt: input.receivedAt };
  const existing = await InventoryLog.findOne({ material: input.material });
  if (existing) {
    await InventoryLog.updateOne({ _id: existing._id }, { $inc: { quantity: input.quantity, quantityToDispatch: input.quantity }, $set: price });
  } else {
    await InventoryLog.create({
      material: input.material,
      productId: input.productId,
      sheet: input.sheet,
      quantity: input.quantity,
      quantityToDispatch: input.quantity,
      totalValue: 0,
      ...price,
    });
  }
  await receiveLot({
    material: input.material,
    productId: input.productId,
    quantity: input.quantity,
    rate: input.rate,
    referenceNo: input.referenceNo,
    vendor: input.vendor,
    receivedAt: input.receivedAt,
  });
  await refreshStockValue(input.material);
}
