/**
 * Restore PO-0152 / PO-0153 / PO-0155 — delivered POs deleted from live (and
 * local) on 2026-12-14 by delete-pos-keep-three, whose goods still sit in
 * site logs (₹1,24,101) while Tally still carries their invoices.
 *
 * Source: the pre-cleanup live snapshot (backups/2026-12-14T10-46-50-272Z).
 * Restores each PO + its vendor invoices + its delivery receipts (0152/0153
 * had none), and re-links the surviving site logs' deliveryReceipt refs.
 *   live   — docs re-inserted exactly as snapshotted (type-revived).
 *   local  — same docs with refs remapped: project by projectId, vendor by
 *            name, material by productId then content key, users by email.
 * Receipts are normalised to the current schema (`invoices[]` array).
 * Dry-run by default; validate-then-write (any unmapped local ref aborts
 * before anything is written). Write with:
 *   SOURCE_URI='mongodb+srv://…/firesafe' LOCAL_URI='mongodb://127.0.0.1:27017' \
 *     npx tsx src/scripts/restore-po0152-0153-0155.ts --apply --confirm=restore-po0152-0153-0155
 */
import path from "node:path";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db, type Document } from "mongodb";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const LIVE_URI = process.env.SOURCE_URI ?? "";
const LOCAL_URI = process.env.LOCAL_URI ?? "";
const SNAP_DIR = process.env.SNAP_DIR ?? path.join(__dirname, "..", "..", "backups", "2026-12-14T10-46-50-272Z");
const ORDER_NOS = ["PO-0152", "PO-0153", "PO-0155"];

if (!LIVE_URI) throw new Error("SOURCE_URI is required (live connection string)");
if (!LOCAL_URI) throw new Error("LOCAL_URI is required (local connection string)");
if (APPLY && CONFIRM !== "restore-po0152-0153-0155") throw new Error("Refusing to write: pass --confirm=restore-po0152-0153-0155");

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

  const snapPos = load("primaryorders.json").filter((o) => ORDER_NOS.includes(String(o.orderNo)));
  if (snapPos.length !== 3) throw new Error(`Snapshot must contain exactly the 3 POs, found ${snapPos.length}`);
  const poIds = new Set(snapPos.map((o) => String(o._id)));
  const snapInvs = load("vendorinvoices.json").filter((v) => poIds.has(String(v.primaryOrder)));
  const snapRecs = load("deliveryreceipts.json").filter((r) => poIds.has(String(r.primaryOrder)));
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

  /* --- validate absent everywhere (by _id and by order/invoice no) ----- */
  for (const [label, db] of [["live", live], ["local", local]] as Array<[string, Db]>) {
    for (const p of pos) {
      if (await db.collection("primaryorders").findOne({ _id: p._id })) throw new Error(`Refusing: PO ${p.orderNo} already exists in ${label}`);
      if (await db.collection("primaryorders").findOne({ orderNo: p.orderNo })) throw new Error(`Refusing: orderNo ${p.orderNo} already exists in ${label}`);
    }
    for (const v of invs) if (await db.collection("vendorinvoices").findOne({ _id: v._id })) throw new Error(`Refusing: invoice ${v.invoiceNo} already exists in ${label}`);
    for (const r of recs) if (await db.collection("deliveryreceipts").findOne({ _id: r._id })) throw new Error(`Refusing: receipt ${r._id} already exists in ${label}`);
  }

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
  for (const p of pos) localPos.push(await remapForLocal(p));
  for (const v of invs) localInvs.push(await remapForLocal(v));
  for (const r of recs) localRecs.push(await remapForLocal(r));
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
  const file = path.join(dir, `restore-po0152-0153-0155-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({ applied: APPLY, pos: pos.map((p) => String(p.orderNo)), invoices: invs.map((v) => String(v.invoiceNo)), receipts: recs.map((r) => String(r._id)), relinkLive, relinkLocal }, null, 2));
  console.log(`Report: ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written. Re-run with --apply --confirm=restore-po0152-0153-0155 to restore.");
    await liveClient.close();
    await localClient.close();
    return;
  }

  console.log("\n── applying ──");
  async function restoreInto(db: Db, label: string, docs: { pos: Document[]; invs: Document[]; recs: Document[] }) {
    await db.collection("primaryorders").insertMany(docs.pos);
    await db.collection("vendorinvoices").insertMany(docs.invs);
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

  await restoreInto(live, "live", { pos, invs, recs });
  await restoreInto(local, "local", { pos: localPos, invs: localInvs, recs: localRecs });
  console.log("\nDone.");
  await liveClient.close();
  await localClient.close();
}

main().catch(async (err) => {
  console.error(`RESTORE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
