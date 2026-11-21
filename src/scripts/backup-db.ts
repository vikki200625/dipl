import mongoose from "mongoose";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { requireEnv } from "../lib/env";

const MONGODB_URI = requireEnv("MONGODB_URI");

async function run() {
  await mongoose.connect(MONGODB_URI);
  const db = mongoose.connection.db;
  if (!db) throw new Error("No database connection");

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join(__dirname, "..", "..", "backups", stamp);
  mkdirSync(outDir, { recursive: true });

  const collections = await db.listCollections().toArray();
  let totalDocs = 0;

  for (const { name } of collections) {
    const docs = await db.collection(name).find({}).toArray();
    writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(docs, null, 2));
    totalDocs += docs.length;
    console.log(`  ${name}: ${docs.length} docs`);
  }

  console.log(`\nBackup complete: ${collections.length} collections, ${totalDocs} documents`);
  console.log(`Saved to: ${outDir}`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
