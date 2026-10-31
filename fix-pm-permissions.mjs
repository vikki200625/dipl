// One-time fix: give PROJECT_MANAGER the read permissions needed for the
// "Add material requirement" dialog to show stock levels and let the
// "additional materials" search work.
//
// Run from the project folder:   node fix-pm-permissions.mjs
// Delete this file afterwards.

import { MongoClient } from "mongodb";

const URI = "mongodb+srv://abhishekautowhat11_db_user:KaV0OyXkYQRqvsG5@cluster0.j4m8qrf.mongodb.net/firesafe";

const client = new MongoClient(URI);
await client.connect();
const roles = client.db("firesafe").collection("roles");

const before = await roles.findOne({ code: "PROJECT_MANAGER" });
console.log("before:", JSON.stringify(before.permissions));

await roles.updateOne(
  { code: "PROJECT_MANAGER" },
  { $addToSet: { permissions: { $each: ["product.view", "inventory.view"] } } }
);

const after = await roles.findOne({ code: "PROJECT_MANAGER" });
console.log("after: ", JSON.stringify(after.permissions));
console.log("\nDone. Refresh the page — the additional-materials search will now work.");

await client.close();
