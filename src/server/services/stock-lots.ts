import mongoose from "mongoose";
import { StockLot } from "@/server/models/stock-lot";
import type { IPriceBand } from "@/server/models/project-site-log";
import * as X from "@/lib/exact-money";

interface ReceiveLotInput {
  material: mongoose.Types.ObjectId | string;
  productId: string;
  quantity: number;
  /** Exact purchase rate as typed or stored (e.g. "110.37"). Never rounded. */
  rate: string | number;
  referenceNo?: string;
  vendor?: mongoose.Types.ObjectId | string;
  warehouse?: mongoose.Types.ObjectId | string;
  receivedAt?: Date;
}

/** Record a stock addition as its own price lot, at its exact rate. */
export async function receiveLot(input: ReceiveLotInput) {
  const rate = X.assertStorable(X.exact(input.rate));
  if (X.toNumber(X.exact(input.quantity)) <= 0) throw new Error("A lot needs a quantity above zero");
  await StockLot.create({
    material: input.material,
    productId: input.productId,
    quantity: input.quantity,
    remaining: input.quantity,
    rate: X.toNumber(rate),
    rateExact: X.toText(rate),
    referenceNo: input.referenceNo,
    vendor: input.vendor,
    warehouse: input.warehouse,
    receivedAt: input.receivedAt ?? new Date(),
  });
}

interface LotRow {
  _id: mongoose.Types.ObjectId;
  remaining: number;
  rate: number;
  rateExact?: string;
  referenceNo?: string;
}

/**
 * Draw down the oldest lots first (FIFO) and return one price band per lot used.
 * Quantities and values are exact: nothing is rounded and nothing is averaged.
 * Any quantity no lot covers (stock from before lots existed) becomes one band
 * at `fallbackRate`. Each lot is updated compare-and-set, so two issues can never
 * spend the same units.
 */
export async function consumeLots(
  material: mongoose.Types.ObjectId | string,
  quantity: number,
  fallbackRate: string | number = "0"
): Promise<IPriceBand[]> {
  const bands: IPriceBand[] = [];
  let need = X.exact(quantity);
  if (!(X.cmp(need, X.exact(0)) > 0)) return bands;

  const lots = await StockLot.find({ material, remaining: { $gt: 0 } })
    .sort({ receivedAt: 1, createdAt: 1, _id: 1 })
    .lean<LotRow[]>();

  for (const lot of lots) {
    if (X.isZero(need)) break;
    const available = X.exact(lot.remaining);
    if (X.cmp(available, X.exact(0)) <= 0) continue;
    const take = X.min(need, available);
    const left = X.sub(available, take);
    // Compare-and-set on the remaining quantity we read: a concurrent issue that took it first makes this miss.
    const res = await StockLot.updateOne(
      { _id: lot._id, remaining: lot.remaining },
      { $set: { remaining: X.toNumber(left) } }
    );
    if (res.modifiedCount !== 1) continue;
    const rate = X.exact(lot.rateExact ?? lot.rate);
    bands.push({
      rate: X.toNumber(rate),
      rateExact: X.toText(rate),
      quantity: X.toNumber(take),
      value: X.toNumber(X.mul(take, rate)),
      valueExact: X.toText(X.mul(take, rate)),
      lot: lot._id,
      ...(lot.referenceNo ? { referenceNo: lot.referenceNo } : {}),
    });
    need = X.sub(need, take);
  }

  if (!X.isZero(need)) {
    const rate = X.exact(fallbackRate);
    bands.push({
      rate: X.toNumber(rate),
      rateExact: X.toText(rate),
      quantity: X.toNumber(need),
      value: X.toNumber(X.mul(need, rate)),
      valueExact: X.toText(X.mul(need, rate)),
    });
  }
  return bands;
}

/** Exact value of a set of bands: the sum of each band's exact value. */
export function bandsValue(bands: IPriceBand[]): X.Exact {
  return bands.reduce((acc, b) => X.add(acc, X.exact(b.valueExact ?? b.value)), X.exact(0));
}

/**
 * A count correction downward: take the oldest lots first (FIFO, like a dispatch) and
 * remember on each lot how much the correction took, so a later upward correction can
 * put exactly those units back at their own rate.
 */
export async function removeForCorrection(material: mongoose.Types.ObjectId | string, quantity: number): Promise<IPriceBand[]> {
  const bands = await consumeLots(material, quantity, "0");
  for (const b of bands) if (b.lot) await StockLot.updateOne({ _id: b.lot }, { $inc: { correctionRemoved: b.quantity } });
  return bands;
}

/**
 * A count correction upward. Units an earlier correction took out go back first, into the
 * same lots at their original rates, oldest lot first (the reverse of how they were taken),
 * so undoing a mistaken correction never re-prices stock. Only what is left beyond that is
 * genuinely new stock and becomes a new lot at the current price.
 */
export async function restoreForCorrection(input: {
  material: mongoose.Types.ObjectId;
  productId: string;
  quantity: number;
  rate: string | number;
  referenceNo: string;
}): Promise<void> {
  let need = X.exact(input.quantity);
  const lots = await StockLot.find({ material: input.material, correctionRemoved: { $gt: 0 } })
    .sort({ receivedAt: 1, createdAt: 1, _id: 1 })
    .lean<{ _id: mongoose.Types.ObjectId; remaining: number; correctionRemoved: number }[]>();
  for (const lot of lots) {
    if (!(X.cmp(need, X.exact(0)) > 0)) break;
    const back = X.min(need, X.exact(lot.correctionRemoved));
    const res = await StockLot.updateOne(
      { _id: lot._id, remaining: lot.remaining, correctionRemoved: lot.correctionRemoved },
      {
        $set: {
          remaining: X.toNumber(X.add(X.exact(lot.remaining), back)),
          correctionRemoved: X.toNumber(X.sub(X.exact(lot.correctionRemoved), back)),
        },
      }
    );
    if (res.modifiedCount !== 1) continue;
    need = X.sub(need, back);
  }
  if (X.cmp(need, X.exact(0)) > 0)
    await receiveLot({
      material: input.material,
      productId: input.productId,
      quantity: X.toNumber(need),
      rate: input.rate,
      referenceNo: input.referenceNo,
    });
}
