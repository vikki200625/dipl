import mongoose from "mongoose";
import { StockLot } from "@/server/models/stock-lot";
import type { IPriceBand } from "@/server/models/project-site-log";

const r2 = (n: number) => Math.round(n * 100) / 100;

interface ReceiveLotInput {
  material: mongoose.Types.ObjectId | string;
  productId: string;
  quantity: number;
  rate: number;
  referenceNo?: string;
  vendor?: mongoose.Types.ObjectId | string;
  warehouse?: mongoose.Types.ObjectId | string;
  receivedAt?: Date;
}

/** Record a received PO line as its own price lot. */
export async function receiveLot(input: ReceiveLotInput) {
  await StockLot.create({
    material: input.material,
    productId: input.productId,
    quantity: input.quantity,
    remaining: input.quantity,
    rate: input.rate,
    referenceNo: input.referenceNo,
    vendor: input.vendor,
    warehouse: input.warehouse,
    receivedAt: input.receivedAt ?? new Date(),
  });
}

/**
 * Draw down the oldest available lots first and return the price bands that
 * make up this issue. Anything not covered by a lot (legacy/manual stock) is
 * returned as one fallback band at `fallbackRate`, so old behaviour is kept.
 * Lot updates are conditional so two simultaneous issues cannot spend the same lot.
 */
export async function consumeLots(
  material: mongoose.Types.ObjectId | string,
  quantity: number,
  fallbackRate = 0
): Promise<IPriceBand[]> {
  const bands: IPriceBand[] = [];
  let need = quantity;
  if (!(need > 0)) return bands;

  const lots = await StockLot.find({ material, remaining: { $gt: 0 } })
    .sort({ receivedAt: 1, createdAt: 1 })
    .lean<{ _id: mongoose.Types.ObjectId; remaining: number; rate: number; referenceNo?: string }[]>();

  for (const lot of lots) {
    if (need <= 0.000001) break;
    const take = Math.min(need, lot.remaining);
    if (!(take > 0)) continue;
    const res = await StockLot.updateOne(
      { _id: lot._id, remaining: { $gte: take } },
      { $inc: { remaining: -take } }
    );
    if (res.modifiedCount !== 1) continue; // another issue took this lot first
    bands.push({
      rate: lot.rate,
      quantity: take,
      value: r2(take * lot.rate),
      lot: lot._id,
      ...(lot.referenceNo ? { referenceNo: lot.referenceNo } : {}),
    });
    need = Math.max(0, need - take);
  }

  if (need > 0.000001) {
    bands.push({ rate: fallbackRate, quantity: need, value: r2(need * fallbackRate) });
  }
  return bands;
}

/** Weighted average rate of a movement's price bands, rounded to 4 decimals. */
export function weightedRate(bands: IPriceBand[], fallback = 0) {
  const qty = bands.reduce((s, b) => s + b.quantity, 0);
  if (!(qty > 0)) return fallback;
  const value = bands.reduce((s, b) => s + b.value, 0);
  return Math.round((value / qty) * 10000) / 10000;
}
