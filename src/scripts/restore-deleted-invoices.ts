/**
 * Restore ALL vendor invoices deleted on 2026-12-14 by delete-pos-keep-three
 * (per its applied reports), with their POs and delivery receipts, from the
 * pre-cleanup live snapshot (backups/2026-12-14T10-46-50-272Z). Docs already
 * restored (e.g. PO-0152/0153/0155 chains) are skipped per target.
 *   live   — docs re-inserted exactly as snapshotted (type-revived).
 *   local  — same docs with refs remapped: project by projectId, vendor by
 *            name, material by productId then content key, users by email.
 * Receipts are normalised to the current schema (`invoices[]` array), and
 * surviving site logs' deliveryReceipt refs are re-linked.
 * Dry-run by default; validates every local ref before writing anything.
 *   SOURCE_URI='mongodb+srv://…/firesafe' LOCAL_URI='mongodb://127.0.0.1:27017' \
 *     npx tsx src/scripts/restore-deleted-invoices.ts --apply --confirm=restore-deleted-invoices
 */
import path from "node:path";
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { MongoClient, ObjectId, type Db, type Document } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const LIVE_URI = process.env.SOURCE_URI ?? "";
const LOCAL_URI = process.env.LOCAL_URI ?? "";
const SNAP_DIR = process.env.SNAP_DIR ?? path.join(__dirname, "..", "..", "backups", "2026-12-14T10-46-50-272Z");
const BACKUPS_DIR = path.join(__dirname, "..", "..", "backups");

if (!LIVE_URI) throw new Error("SOURCE_URI is required (live connection string)");
if (!LOCAL_URI) throw new Error("LOCAL_URI is required (local connection string)");
if (APPLY && CONFIRM !== "restore-deleted-invoices") throw new Error("Refusing to write: pass --confirm=restore-deleted-invoices");

const OID_FIELDS = new Set(["_id", "material", "product", "vendor", "project", "primaryOrder", "purchaseOrder", "warehouse", "deliveryReceipt", "invoice", "createdBy", "postedBy", "deliveredBy", "stockTransfer"]);
const DATE_FIELDS = new Set(["createdAt", "updatedAt", "orderDate", "expectedDate", "receivedAt", "deliveredAt", "postedAt", "date", "addedAt"]);
const OID_RE = /^[0-9a-f]{24}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

function revive(v: unknown, key?: string): unknown {
  if (Array.isArray(v)) return v.map((x) => revive(x, key === "invoices" ? "_id" : key));
  if (v && typeof v === "object") {
    const out: Document = {};
    for (const [k, val] of Object.entries(v as Document)) out[k] = revive(val, k);
    return out;
  }
  if (typeof v === "string" && key && OID_FIELDS.has(key) && OID_RE.test(v)) return new ObjectId(v);
  if (typeof v === "string" && key && DATE_FIELDS.has(key) && ISO_RE.test(v)) return new Date(v);
  return v;
}

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const contentKey = (d: Document) => [d.name, d.size, d.make, d.modelNo, d.unit].map(norm).join(" | ");

async function main() {
  const load = (f: string) => JSON.parse(readFileSync(path.join(SNAP_DIR, f), "utf8")) as Document[];

  // Universe = every invoice id the Dec-14 cleanup deleted (both applied reports).
  const deletedIds = new Set<string>();
  for (const f of readdirSync(BACKUPS_DIR).filter((f) => /^delete-pos-.*-applied\.json$/.test(f))) {
    const rep = JSON.parse(readFileSync(path.join(BACKUPS_DIR, f), "utf8")) as { deletedInvoices?: string[] };
    for (const id of rep.deletedInvoices ?? []) deletedIds.add(String(id));
  }
  if (!deletedIds.size) throw new Error("No deleted invoice ids found in delete-pos applied reports");
  const snapInvs = load("vendorinvoices.json").filter((v) => deletedIds.has(String(v._id)));
  const poIds = new Set(snapInvs.map((v) => String(v.primaryOrder)));
  const snapPos = load("primaryorders.json").filter((o) => poIds.has(String(o._id)));
  const snapRecs = load("deliveryreceipts.json").filter((r) => poIds.has(String(r.primaryOrder)));
  const ORDER_NOS = snapPos.map((o) => String(o.orderNo));
  const snapLogs = load("projectsitelogs.json").filter((s) => ORDER_NOS.includes(String(s.referenceNo)));

  const pos = snapPos.map((d) => revive(d) as Document);
  const invs = snapInvs.map((d) => revive(d) as Document);
  const recs = snapRecs.map((d) => {
    const r = revive(d) as Document;
    if (r.invoice && !r.invoices) r.invoices = [r.invoice];
    delete r.invoice;
    return r;
  });
  console.log(`Snapshot: POs=[${pos.map((p) => String(p.orderNo)).join(", ")}] invoices=[${invs.map((v) => String(v.invoiceNo)).join(", ")}] receipts=${recs.length} sitelogs=${snapLogs.length}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);

  const liveClient = new MongoClient(LIVE_URI);
  const localClient = new MongoClient(LOCAL_URI);
  await liveClient.connect();
  await localClient.connect();
  const live = liveClient.db("firesafe");
  const local = localClient.db("dipl_local");

  /* --- per-target insert sets (skip anything already restored) --------- */
  async function missingIn(db: Db) {
    const present = async (coll: string, id: unknown) => !!(await db.collection(coll).findOne({ _id: id as ObjectId }, { projection: { _id: 1 } }));
    const pick = async <T extends Document>(docs: T[], coll: string): Promise<T[]> => {
      const out: T[] = [];
      for (const d of docs) if (!(await present(coll, d._id))) out.push(d);
      return out;
    };
    return {
      pos: await pick(pos, "primaryorders"),
      invs: await pick(invs, "vendorinvoices"),
      recs: await pick(recs, "deliveryreceipts"),
    };
  }
  const liveInsert = await missingIn(live);
  const localMissing = await missingIn(local);
  console.log(`To insert live: POs=${liveInsert.pos.map((p) => String(p.orderNo)).join(",") || "none"} invoices=${liveInsert.invs.map((v) => String(v.invoiceNo)).join(",") || "none"} receipts=${liveInsert.recs.length}`);
  console.log(`To insert local: POs=${localMissing.pos.map((p) => String(p.orderNo)).join(",") || "none"} invoices=${localMissing.invs.map((v) => String(v.invoiceNo)).join(",") || "none"} receipts=${localMissing.recs.length}`);
  const localPosIds = new Set(localMissing.pos.map((p) => String(p._id)));
  const localInvIds = new Set(localMissing.invs.map((v) => String(v._id)));
  const localRecIds = new Set(localMissing.recs.map((r) => String(r._id)));

  /* --- local remaps (validate everything before writing anything) ------ */
  const liveMatCache = new Map<string, Document | null>();
  const liveMaterial = async (id: unknown): Promise<Document | null> => {
    const k = String(id);
    if (!liveMatCache.has(k)) liveMatCache.set(k, await live.collection("materials").findOne({ _id: new ObjectId(k) }));
    return liveMatCache.get(k) ?? null;
  };
  const localMats = await local.collection("materials").find({}).toArray();
  const matByPid = new Map(localMats.map((m) => [String(m.productId), m._id as ObjectId]));
  const matByContent = new Map(localMats.map((m) => [contentKey(m), m._id as ObjectId]));
  const unmapped: string[] = [];

  async function mapMaterialLocal(liveMatId: unknown, productIdHint?: unknown): Promise<ObjectId | null> {
    if (productIdHint && matByPid.has(String(productIdHint))) return matByPid.get(String(productIdHint)) ?? null;
    if (liveMatId) {
      const lm = await liveMaterial(liveMatId);
      if (lm) {
        if (matByPid.has(String(lm.productId))) return matByPid.get(String(lm.productId)) ?? null;
        const byContent = matByContent.get(contentKey(lm));
        if (byContent) return byContent;
        unmapped.push(`${String(lm.productId)} | ${String(lm.name)}`);
      }
    }
    return null;
  }
  const localVendorByName = new Map((await local.collection("vendors").find({}).toArray()).map((v) => [String(v.vendorName), v._id as ObjectId]));
  const localProjectByCode = new Map((await local.collection("projects").find({}).toArray()).map((p) => [String(p.projectId), p._id as ObjectId]));
  const localUserByEmail = new Map<string, ObjectId>();
  for (const u of await local.collection("users").find({}).toArray()) if (u.email) localUserByEmail.set(String(u.email).toLowerCase(), u._id as ObjectId);

  async function remapUserLocal(liveId: unknown): Promise<ObjectId | null> {
    if (!liveId) return null;
    const lu = await live.collection("users").findOne({ _id: liveId as ObjectId });
    return lu?.email ? localUserByEmail.get(String(lu.email).toLowerCase()) ?? null : null;
  }

  async function remapForLocal(doc: Document): Promise<Document> {
    const out: Document = { ...doc };
    for (const [k, v] of Object.entries(doc)) {
      if (v == null) continue;
      if (k === "project") {
        const lp = await live.collection("projects").findOne({ _id: v as ObjectId });
        const mapped = lp ? localProjectByCode.get(String(lp.projectId)) ?? null : null;
        if (!mapped) unmapped.push(`project ${String(lp?.projectId ?? v)}`);
        out[k] = mapped;
      } else if (k === "vendor") {
        const lv = await live.collection("vendors").findOne({ _id: v as ObjectId });
        const mapped = lv ? localVendorByName.get(String(lv.vendorName)) ?? null : null;
        if (!mapped) unmapped.push(`vendor ${String(lv?.vendorName ?? v)}`);
        out[k] = mapped;
      } else if (k === "material" || k === "product") {
        out[k] = await mapMaterialLocal(v, doc.productId);
      } else if (k === "createdBy" || k === "postedBy" || k === "deliveredBy") {
        out[k] = await remapUserLocal(v);
      }
    }
    if (Array.isArray(doc.lines)) {
      out.lines = await Promise.all(
        (doc.lines as Document[]).map(async (l) => {
          const nl: Document = { ...l };
          if (nl.material) nl.material = await mapMaterialLocal(nl.material, nl.productId);
          if (nl.product) nl.product = await mapMaterialLocal(nl.product, nl.productId);
          return nl;
        }),
      );
    }
    return out;
  }

  const localPos: Document[] = [];
  const localInvs: Document[] = [];
  const localRecs: Document[] = [];
  for (const p of pos.filter((x) => localPosIds.has(String(x._id)))) localPos.push(await remapForLocal(p));
  for (const v of invs.filter((x) => localInvIds.has(String(x._id)))) localInvs.push(await remapForLocal(v));
  for (const r of recs.filter((x) => localRecIds.has(String(x._id)))) localRecs.push(await remapForLocal(r));
  if (unmapped.length) throw new Error(`Refusing: unmapped local refs: ${[...new Set(unmapped)].join("; ")}`);

  /* --- plan: site-log relink matches ----------------------------------- */
  const logKey = (s: Document) => `${String(s.referenceNo)}|${String(s.productId)}|${String(s.quantity)}|${String(s.type)}|${new Date(s.date as string).toISOString()}`;
  async function planRelink(db: Db): Promise<number> {
    const logs = await db.collection("projectsitelogs").find({ referenceNo: { $in: ORDER_NOS } }).toArray();
    const byKey = new Map(logs.map((s) => [logKey(s as Document), s]));
    let matched = 0;
    for (const s of snapLogs) if (s.deliveryReceipt && byKey.has(logKey(s))) matched++;
    return matched;
  }
  const relinkLive = await planRelink(live);
  const relinkLocal = await planRelink(local);
  console.log(`Site-log relink matches: live ${relinkLive}/${snapLogs.filter((s) => s.deliveryReceipt).length}, local ${relinkLocal}/${snapLogs.filter((s) => s.deliveryReceipt).length}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `restore-deleted-invoices-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ applied: APPLY, pos: pos.map((p) => String(p.orderNo)), invoices: invs.map((v) => String(v.invoiceNo)), receipts: recs.map((r) => String(r._id)), relinkLive, relinkLocal }, null, 2));
  console.log(`Report: ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written. Re-run with --apply --confirm=restore-deleted-invoices to restore.");
    await liveClient.close();
    await localClient.close();
    return;
  }

  console.log("\n── applying ──");
  async function restoreInto(db: Db, label: string, docs: { pos: Document[]; invs: Document[]; recs: Document[] }) {
    if (docs.pos.length) await db.collection("primaryorders").insertMany(docs.pos);
    if (docs.invs.length) await db.collection("vendorinvoices").insertMany(docs.invs);
    if (docs.recs.length) await db.collection("deliveryreceipts").insertMany(docs.recs);
    // Re-link surviving site logs to their receipts (natural-key match).
    const logs = await db.collection("projectsitelogs").find({ referenceNo: { $in: ORDER_NOS } }).toArray();
    const byKey = new Map(logs.map((s) => [logKey(s as Document), s]));
    let relinked = 0;
    for (const s of snapLogs) {
      if (!s.deliveryReceipt) continue;
      const target = byKey.get(logKey(s));
      if (target && String(target.deliveryReceipt ?? "") !== String(s.deliveryReceipt)) {
        await db.collection("projectsitelogs").updateOne({ _id: target._id }, { $set: { deliveryReceipt: new ObjectId(String(s.deliveryReceipt)) } });
        relinked++;
      }
    }
    console.log(`  ${label}: POs+invoices+receipts inserted; site logs relinked ${relinked}`);
  }

  await restoreInto(live, "live", liveInsert);
  await restoreInto(local, "local", { pos: localPos, invs: localInvs, recs: localRecs });
  console.log("\nDone.");
  await liveClient.close();
  await localClient.close();
}

main().catch(async (err) => {
  console.error(`RESTORE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
