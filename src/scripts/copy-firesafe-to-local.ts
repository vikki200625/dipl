/**
 * One-way copy of the remote `firesafe` database into the local `dipl_local` database.
 *
 * The source is only ever read (listCollections / find / indexes). Every write goes
 * to the local MongoDB. Documents keep their original _ids so all ObjectId
 * references stay valid, and indexes are recreated on the local collections.
 *
 * Usage:
 *   npx tsx src/scripts/copy-firesafe-to-local.ts "mongodb+srv://user:pass@cluster/..."
 *
 * Optional env vars: SOURCE_DB (default firesafe), TARGET_URI (default local),
 * TARGET_DB (default dipl_local).
 */
import { MongoClient, type Db } from "mongodb";

const sourceUri = process.argv[2] ?? process.env.SOURCE_MONGODB_URI;
const sourceDbName = process.env.SOURCE_DB ?? "firesafe";
const targetUri = process.env.TARGET_URI ?? "mongodb://127.0.0.1:27017";
const targetDbName = process.env.TARGET_DB ?? "dipl_local";
const BATCH_SIZE = 500;

if (!sourceUri) {
  console.error("Pass the source MongoDB URI as the first argument or set SOURCE_MONGODB_URI.");
  process.exit(1);
}
if (targetUri.includes("mongodb+srv://") || !/127\.0\.0\.1|localhost/.test(targetUri)) {
  console.error(`Refusing to write to a non-local target: ${targetUri}`);
  process.exit(1);
}

const sourceClient = new MongoClient(sourceUri);
const targetClient = new MongoClient(targetUri);

async function collectionNames(db: Db): Promise<string[]> {
  const infos = await db.listCollections().toArray();
  return infos.map((c) => c.name).filter((n) => !n.startsWith("system.")).sort();
}

async function main() {
  await sourceClient.connect();
  await targetClient.connect();

  const source = sourceClient.db(sourceDbName);
  const target = targetClient.db(targetDbName);
  const names = await collectionNames(source);

  console.log(`Source: ${sourceDbName} (${names.length} collections) — read only`);
  console.log(`Target: ${targetUri}/${targetDbName} — collections will be replaced`);

  // Drop every local collection first so the result is an exact mirror, not a merge.
  for (const name of await collectionNames(target)) {
    await target.collection(name).drop();
    console.log(`  dropped local collection: ${name}`);
  }

  for (const name of names) {
    const src = source.collection(name);
    const dst = target.collection(name);
    const docs = await src.find({}).toArray();

    for (let i = 0; i < docs.length; i += BATCH_SIZE) {
      await dst.insertMany(docs.slice(i, i + BATCH_SIZE), { ordered: true });
    }

    // Recreate the source indexes (skip the implicit _id index, which MongoDB
    // already built when the documents were inserted).
    for (const index of await src.indexes()) {
      if (index.name === "_id_") continue;
      const options: Record<string, unknown> = { ...(index as unknown as Record<string, unknown>) };
      delete options.key;
      delete options.v;
      delete options.ns;
      await dst.createIndex(index.key, options);
    }

    const count = await dst.countDocuments();
    console.log(`  ${name.padEnd(22)} ${String(count).padStart(5)} docs`);
    if (count !== docs.length) throw new Error(`Count mismatch on ${name}: ${count} != ${docs.length}`);
  }

  console.log("Copy complete. Local database now mirrors the remote app database.");
}

main()
  .catch((err: unknown) => {
    console.error("COPY FAILED:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sourceClient.close();
    await targetClient.close();
  });
