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
export async function nextOrderNo(): Promise<string> {
  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error("Database is not connected");

  const counters = db.collection<{ _id: string; seq: number }>("counters");

  // Seed once, from the highest number ever used (not from a document count).
  if (!(await counters.findOne({ _id: COUNTER_ID }))) {
    const used = await db
      .collection<{ orderNo: string }>("primaryorders")
      .find({ orderNo: /^PO-\d+$/ }, { projection: { orderNo: 1 } })
      .toArray();
    const highest = used.reduce((max, doc) => {
      const n = Number(doc.orderNo.slice(3));
      return Number.isFinite(n) ? Math.max(max, n) : max;
    }, 0);

    // Two concurrent first-time callers may both try to seed. `$setOnInsert`
    // makes only the first one win; both then increment the single counter.
    await counters.updateOne(
      { _id: COUNTER_ID },
      { $setOnInsert: { seq: highest } },
      { upsert: true }
    );
  }

  const counter = await counters.findOneAndUpdate(
    { _id: COUNTER_ID },
    { $inc: { seq: 1 } },
    { returnDocument: "after", upsert: true }
  );
  if (!counter) throw new Error("Could not allocate a purchase order number");

  return `PO-${String(counter.seq).padStart(4, "0")}`;
}
