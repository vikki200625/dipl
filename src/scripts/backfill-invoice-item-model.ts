/**
 * One-time migration: set `lines[].itemModel` on existing VendorInvoice docs.
 *
 * Invoices captured against a logistics PrimaryOrder store Material ids in
 * `lines[].product`; standalone ones store Product ids. The schema now needs
 * `itemModel` to populate the right catalogue (see server/models/vendor-invoice.ts) —
 * older documents predate the field and default to "Product", which breaks
 * population (and so hides the item name) for primaryOrder-linked invoices.
 *
 * Usage: npx tsx --env-file=.env.local src/scripts/backfill-invoice-item-model.ts
 */
import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { VendorInvoice } from "../server/models/vendor-invoice";

const MONGODB_URI = requireEnv("MONGODB_URI");

async function run() {
  await mongoose.connect(MONGODB_URI);

  const materialRes = await VendorInvoice.updateMany(
    { primaryOrder: { $exists: true, $ne: null } },
    { $set: { "lines.$[].itemModel": "Material" } }
  );
  const productRes = await VendorInvoice.updateMany(
    { primaryOrder: { $exists: false } },
    { $set: { "lines.$[].itemModel": "Product" } }
  );

  console.log(`Logistics-linked invoices updated: ${materialRes.modifiedCount}`);
  console.log(`Standalone invoices updated: ${productRes.modifiedCount}`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Backfill failed:", err);
  process.exit(1);
});
