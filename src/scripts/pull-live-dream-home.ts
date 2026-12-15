/**
 * Pull the Dream Home project (DIPL-K20-8) from LIVE into LOCAL dipl_local,
 * replacing the local copy so local looks exactly like live for this project.
 *
 * Scope (collections carrying a `project` ref to Dream Home): the project
 * doc itself, boqitems, challans, grns, materialshortages, projectsitelogs
 * and projectmaterials. Live and local use different _ids for the same
 * project/materials/users, so references are remapped:
 *   project   live _id -> local _id (DIPL-K20-8 on both sides)
 *   material  live _id -> local _id, by productId, falling back to the
 *             normalised content key (name|size|make|modelNo|unit)
 *   users     live _id -> local _id, by email (unmapped -> null)
 * Live document _ids are preserved on insert (after the local Dream Home
 * docs in that collection are removed), unless they collide with a
 * non-Dream-Home local doc, in which case a fresh ObjectId is minted.
 * challanNo/grnNo are globally unique and live/local numbered independently,
 * so Dream Home docs whose live number is already taken locally by another
 * project are renumbered above every existing number (mapping logged).
 *
 * Safety: dry-run by default (prints counts + unmapped refs, writes the
 * local backup report); the full local Dream Home docs are dumped to
 * backups/ before any write. Write with:
 *   SOURCE_URI='mongodb+srv://…/firesafe' SOURCE_DB=firesafe \
 *   TARGET_URI='mongodb://127.0.0.1:27017' TARGET_DB=dipl_local \
 *     npx tsx src/scripts/pull-live-dream-home.ts --apply --confirm=dipl_local
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db, type Document } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const SOURCE_URI = process.env.SOURCE_URI ?? "";
const SOURCE_DB = process.env.SOURCE_DB ?? "firesafe";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "dipl_local";

if (!SOURCE_URI) throw new Error("SOURCE_URI is required (live connection string)");
if (!TARGET_URI) throw new Error("TARGET_URI is required (local connection string)");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const COLLECTIONS = ["boqitems", "challans", "grns", "materialshortages", "projectsitelogs", "projectmaterials"] as const;
const USER_FIELDS = new Set(["createdBy", "deliveredBy", "approvedBy", "updatedBy"]);

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const contentKey = (d: Document) => [d.name, d.size, d.make, d.modelNo, d.unit].map(norm).join(" | ");

async function main() {
  const srcClient = new MongoClient(SOURCE_URI);
  const dstClient = new MongoClient(TARGET_URI);
  await srcClient.connect();
  await dstClient.connect();
  const src: Db = srcClient.db(SOURCE_DB);
  const dst: Db = dstClient.db(TARGET_DB);

  const liveProject = await src.collection("projects").findOne({ projectId: "DIPL-K20-8", name: /dream home/i });
  if (!liveProject) throw new Error("Live Dream Home project (DIPL-K20-8) not found");
  const localProject = await dst.collection("projects").findOne({ projectId: "DIPL-K20-8", name: /dream home/i });
  if (!localProject) throw new Error("Local Dream Home project (DIPL-K20-8) not found");
  const livePid = liveProject._id as ObjectId;
  const localPid = localProject._id as ObjectId;
  console.log(`Live ${SOURCE_DB} Dream Home _id=${String(livePid)} -> Local ${TARGET_DB} _id=${String(localPid)}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);

  /* --- id maps ------------------------------------------------------- */
  const localMats = await dst.collection("materials").find({}).toArray();
  const matByProductId = new Map(localMats.map((m) => [String(m.productId), m._id as ObjectId]));
  const matByContent = new Map(localMats.map((m) => [contentKey(m), m._id as ObjectId]));

  const liveMatCache = new Map<string, Document | null>();
  async function liveMaterial(id: ObjectId): Promise<Document | null> {
    const k = String(id);
    if (!liveMatCache.has(k)) liveMatCache.set(k, await src.collection("materials").findOne({ _id: id }));
    return liveMatCache.get(k) ?? null;
  }
  const unmappedMaterials = new Map<string, string>();
  async function mapMaterial(liveId: unknown, productIdHint?: unknown): Promise<ObjectId | null> {
    if (!liveId && !productIdHint) return null;
    if (productIdHint && matByProductId.has(String(productIdHint))) return matByProductId.get(String(productIdHint)) ?? null;
    if (liveId) {
      const lm = await liveMaterial(liveId as ObjectId);
      if (lm) {
        if (matByProductId.has(String(lm.productId))) return matByProductId.get(String(lm.productId)) ?? null;
        const byContent = matByContent.get(contentKey(lm));
        if (byContent) return byContent;
        unmappedMaterials.set(String(liveId), `${String(lm.productId)} | ${String(lm.name)} | ${String(lm.size ?? "")}`);
      }
    }
    return null;
  }

  const localUsersByEmail = new Map<string, ObjectId>();
  for (const u of await dst.collection("users").find({}).toArray()) {
    if (u.email) localUsersByEmail.set(String(u.email).toLowerCase(), u._id as ObjectId);
  }
  const unmappedUsers = new Set<string>();
  async function mapUser(liveId: unknown): Promise<ObjectId | null> {
    if (!liveId) return null;
    const lu = await src.collection("users").findOne({ _id: liveId as ObjectId });
    const email = lu?.email ? String(lu.email).toLowerCase() : "";
    const mapped = email ? localUsersByEmail.get(email) ?? null : null;
    if (!mapped) unmappedUsers.add(email || String(liveId));
    return mapped;
  }

  /* --- unique-number renumbering (challanNo / grnNo) ------------------- */
  const renumbered: Record<string, string> = {};
  const renumberById = new Map<string, { field: string; value: string }>();
  async function planRenumber(coll: string, field: string, liveDocsForColl: Document[]) {
    const existing = new Set<string>();
    let maxExisting = 0;
    let maxLive = 0;
    const parse = (no: string) => {
      const m = /^(\D*)(\d+)$/.exec(no);
      return m ? { prefix: m[1], num: Number(m[2]), width: m[2].length } : null;
    };
    for (const d of await dst.collection(coll).find({ project: { $ne: localPid } }, { projection: { [field]: 1 } }).toArray()) {
      const no = String(d[field] ?? "");
      existing.add(no);
      const p = parse(no);
      if (p) maxExisting = Math.max(maxExisting, p.num);
    }
    const sorted = [...liveDocsForColl].sort((a, b) => String(a[field]).localeCompare(String(b[field])));
    for (const d of sorted) {
      const p = parse(String(d[field] ?? ""));
      if (p) maxLive = Math.max(maxLive, p.num);
    }
    let counter = Math.max(maxExisting, maxLive);
    const assigned = new Set<string>();
    for (const d of sorted) {
      const no = String(d[field] ?? "");
      const p = parse(no);
      if (!p || (!existing.has(no) && !assigned.has(no))) {
        assigned.add(no);
        continue;
      }
      counter++;
      const fresh = `${p.prefix}${String(counter).padStart(p.width, "0")}`;
      assigned.add(fresh);
      renumberById.set(String(d._id), { field, value: fresh });
      renumbered[`${no} (${coll})`] = fresh;
    }
  }

  /* --- transform ------------------------------------------------------ */
  async function transform(doc: Document): Promise<Document> {
    const out: Document = { ...doc };
    const renum = renumberById.get(String(doc._id));
    if (renum) out[renum.field] = renum.value;
    for (const [k, v] of Object.entries(doc)) {
      if (v == null) continue;
      if (k === "project" && String(v) === String(livePid)) out[k] = localPid;
      else if (k === "material" || k === "product") {
        const mapped = await mapMaterial(v, doc.productId);
        out[k] = mapped; // null when the catalogue item no longer exists locally; productId string still identifies it
      } else if (USER_FIELDS.has(k) && (v instanceof ObjectId || /^[0-9a-f]{24}$/i.test(String(v)))) {
        out[k] = await mapUser(v instanceof ObjectId ? v : new ObjectId(String(v)));
      }
    }
    return out;
  }

  /* --- plan + backup --------------------------------------------------- */
  const plan: Record<string, { live: number; local: number }> = {};
  const localBackup: Record<string, Document[]> = { projects: [localProject] };
  const liveDocs: Record<string, Document[]> = {};
  for (const coll of COLLECTIONS) {
    const live = await src.collection(coll).find({ project: livePid }).toArray();
    const local = await dst.collection(coll).find({ project: localPid }).toArray();
    liveDocs[coll] = live;
    localBackup[coll] = local;
    plan[coll] = { live: live.length, local: local.length };
    console.log(`  ${coll}: live ${live.length} -> local ${local.length} (replace)`);
  }
  await planRenumber("challans", "challanNo", liveDocs.challans);
  await planRenumber("grns", "grnNo", liveDocs.grns);
  if (Object.keys(renumbered).length) {
    console.log(`Renumbered colliding Dream Home numbers: ${Object.entries(renumbered).map(([k, v]) => `${k} -> ${v}`).join("; ")}`);
  }

  // Transforming now also surfaces every unmapped material/user in dry-run.
  const transformed: Record<string, Document[]> = {};
  for (const coll of COLLECTIONS) transformed[coll] = [];
  for (const coll of COLLECTIONS) {
    for (const d of liveDocs[coll]) transformed[coll].push(await transform(d));
  }
  if (unmappedMaterials.size) {
    console.log(`\nUnmapped materials (no local match by productId or content):`);
    for (const [id, desc] of unmappedMaterials) console.log(`  live ${id}: ${desc}`);
  }
  if (unmappedUsers.size) console.log(`\nUnmapped users (createdBy/deliveredBy -> null): ${[...unmappedUsers].join(", ")}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `pull-dream-home-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ source: SOURCE_DB, target: TARGET_DB, applied: APPLY, plan, renumbered, unmappedMaterials: Object.fromEntries(unmappedMaterials), localBackup }, null, 2));
  console.log(`Backup/report (local docs being replaced): ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written. Re-run with --apply to pull Dream Home into local.");
    await srcClient.close();
    await dstClient.close();
    return;
  }

  console.log("\n── applying ──");
  // Project doc: whole-field replace from live, keeping the local _id.
  const liveFields: Document = { ...(liveProject as Document) };
  delete liveFields._id;
  await dst.collection("projects").replaceOne({ _id: localPid }, { ...liveFields, _id: localPid });
  console.log("  projects: Dream Home doc replaced from live");

  for (const coll of COLLECTIONS) {
    const docs = transformed[coll];
    await dst.collection(coll).deleteMany({ project: localPid });
    let reminted = 0;
    const prepared: Document[] = [];
    for (const d of docs) {
      const clash = d._id ? await dst.collection(coll).findOne({ _id: d._id }, { projection: { _id: 1 } }) : null;
      if (clash) {
        reminted++;
        prepared.push({ ...d, _id: new ObjectId() });
      } else prepared.push(d);
    }
    if (prepared.length) await dst.collection(coll).insertMany(prepared);
    console.log(`  ${coll}: deleted local, inserted ${prepared.length}${reminted ? ` (${reminted} _ids reminted after collisions)` : ""}`);
  }

  console.log(`\nDone. Report: ${file}`);
  await srcClient.close();
  await dstClient.close();
}

main().catch(async (err) => {
  console.error(`PULL FAILED: ${(err as Error).message}`);
  process.exit(1);
});
