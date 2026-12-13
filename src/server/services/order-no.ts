import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";

const COUNTER_ID = "primary_order";

/**
 * Allocates the next purchase-order number from a persistent atomic counter.
 *
 * The old approach counted documents (`countDocuments({}) + 1`) and derived the
 * number from that count. Once any order is deleted the count no longer matches
 * the highest number in use, so every generated number collides with an
 * existing one and the unique index rejects the insert forever. Counting is
 * also unsafe under concurrency: two requests can read the same count.
 *
 * A counter with `$inc` gives each caller a distinct number even when requests
 * arrive at the same time. Existing databases are seeded from the highest
 * number already in use, so gaps left by deleted orders are harmless.
 */
interface SequenceOptions {
  /** _id of the row in the `counters` collection. */
  counterId: string;
  /** Prefix the generated number starts with, e.g. "PO-". */
  prefix: string;
  /** Zero-padding width for the numeric part. */
  padding: number;
  /** Collection to scan when seeding the counter for the first time. */
  collection: string;
  /** Field in that collection holding the existing numbers. */
  field: string;
}

/**
 * Allocates the next raw number in a persistent, atomic, per-document-type sequence
 * (`counters` collection, one row per type). Counting documents (`countDocuments({}) + 1`)
 * is unsafe: once any document is deleted the count no longer matches the highest number
 * in use, so every generated number collides with an existing one; it is also unsafe
 * under concurrency, since two requests can read the same count. A counter with `$inc`
 * gives each caller a distinct number even when requests arrive at the same time.
 *
 * `seedRegex` must have its numeric part in capture group 1 — it's how the counter
 * is seeded from whatever number format a collection's documents already use.
 */
async function allocateRawSequence(counterId: string, collection: string, field: string, seedRegex: RegExp): Promise<number> {
  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error("Database is not connected");

  const counters = db.collection<{ _id: string; seq: number }>("counters");

  // Seed once, from the highest number ever used (not from a document count).
  if (!(await counters.findOne({ _id: counterId }))) {
    const used = await db
      .collection<Record<string, string>>(collection)
      .find({ [field]: seedRegex }, { projection: { [field]: 1 } })
      .toArray();
    const highest = used.reduce((max, doc) => {
      const m = String(doc[field]).match(seedRegex);
      const n = m ? Number(m[1]) : NaN;
      return Number.isFinite(n) ? Math.max(max, n) : max;
    }, 0);

    // Two concurrent first-time callers may both try to seed. `$setOnInsert`
    // makes only the first one win; both then increment the single counter.
    await counters.updateOne(
      { _id: counterId },
      { $setOnInsert: { seq: highest } },
      { upsert: true }
    );
  }

  const counter = await counters.findOneAndUpdate(
    { _id: counterId },
    { $inc: { seq: 1 } },
    { returnDocument: "after", upsert: true }
  );
  if (!counter) throw new Error(`Could not allocate a ${counterId} number`);

  return counter.seq;
}

async function allocateSequence(opts: SequenceOptions): Promise<string> {
  const seq = await allocateRawSequence(opts.counterId, opts.collection, opts.field, new RegExp(`^${opts.prefix}(\\d+)$`));
  return `${opts.prefix}${String(seq).padStart(opts.padding, "0")}`;
}

/** The Indian financial year (1 Apr – 31 Mar) a date falls in, as "26-27". */
function financialYear(d = new Date()): string {
  const startYear = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${String(startYear).slice(-2)}-${String(startYear + 1).slice(-2)}`;
}

export async function nextOrderNo(): Promise<string> {
  const seq = await allocateRawSequence(COUNTER_ID, "primaryorders", "orderNo", /DIPL\s*-\s*(\d+)\//);
  return `DIPL - ${seq}/${financialYear()}`;
}

export async function nextChallanNo(): Promise<string> {
  return allocateSequence({ counterId: "challan", prefix: "CH-", padding: 4, collection: "challans", field: "challanNo" });
}

export async function nextGrnNo(): Promise<string> {
  return allocateSequence({ counterId: "grn", prefix: "GRN-", padding: 4, collection: "grns", field: "grnNo" });
}

export async function nextBundleNo(): Promise<string> {
  return allocateSequence({ counterId: "bundle", prefix: "BND-", padding: 6, collection: "bundleinstances", field: "number" });
}

export async function nextTransferNo(): Promise<string> {
  return allocateSequence({ counterId: "transfer", prefix: "TRF-", padding: 4, collection: "stocktransfers", field: "transferNo" });
}
