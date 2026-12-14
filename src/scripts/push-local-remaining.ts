/**
 * Push the collections the catalogue/operations merges do not cover from the
 * local `dipl_local` database into the live database (default `firesafe`).
 *
 * Phases (run masters BEFORE merge-local-operations so its createdBy mapping
 * resolves local-only users):
 *   --phase=masters    roles, users, customers, vendors, employees, warehouses
 *                      insert-missing by natural key only; matched live rows
 *                      are never overwritten (credentials/masters stay live-side).
 *   --phase=remaining  deliveryreceipts, vendorinvoices, stocktransfers,
 *                      boqitems, materialshortages, auditlogs, counters,
 *                      PO.invoiceId patch, missing-index creation.
 *
 * Dream Home (local project 6b0015bf07764947b701613a) is excluded exactly as
 * in merge-local-operations, unless --include-dream-home is passed, in which
 * case DH documents are mapped onto the live Dream Home project.
 * Dry-run by default. Write with:
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *     npx tsx src/scripts/push-local-remaining.ts --phase=masters --apply --confirm=firesafe
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db, type Document } from "mongodb";

const APPLY = process.argv.includes("--apply");
const INCLUDE_DH = process.argv.includes("--include-dream-home");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const PHASE = process.argv.find((a) => a.startsWith("--phase="))?.slice("--phase=".length) ?? "all";
const SOURCE_URI = process.env.SOURCE_URI ?? "mongodb://127.0.0.1:27017";
const SOURCE_DB = process.env.SOURCE_DB ?? "dipl_local";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";
const DREAM_HOME = "6b0015bf07764947b701613a";

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (!["masters", "remaining", "all"].includes(PHASE)) throw new Error(`Unknown --phase=${PHASE}`);
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const contentKey = (d: Document) => [d.name, d.size, d.make, d.modelNo, d.unit].map(norm).join(" | ");
const keyOf = (d: Document, withCategory: boolean) =>
  withCategory ? `${contentKey(d)} || ${norm(d.category)}` : contentKey(d);
const looseKey = (d: Document) =>
  [norm(d.name), norm(d.size), norm(d.unit ?? "Nos"), norm(d.category)].join("|");
const looseNoCatKey = (d: Document) => [norm(d.name), norm(d.size), norm(d.unit ?? "Nos")].join("|");
const isQa = (productId: unknown) => /^QA/i.test(String(productId ?? ""));
const stripId = (doc: Document) => {
  const rest = { ...doc };
  delete rest._id;
  return rest;
};

const counts = new Map<string, number>();
const tally = (label: string, n = 1) => counts.set(label, (counts.get(label) ?? 0) + n);
const warnings: string[] = [];

async function load(db: Db, name: string): Promise<Document[]> {
  return db.collection(name).find({}).toArray();
}

async function main() {
  const srcClient = new MongoClient(SOURCE_URI);
  const dstClient = new MongoClient(TARGET_URI);
  await srcClient.connect();
  await dstClient.connect();
  const src = srcClient.db(SOURCE_DB);
  const dst = dstClient.db(TARGET_DB);
  console.log(`Source ${SOURCE_DB} -> Target ${TARGET_DB} phase=${PHASE}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}\n`);

  const srcAll: Record<string, Document[]> = {};
  const collNames = (await src.listCollections().toArray()).map((c) => c.name).filter((n) => !n.startsWith("system."));
  for (const n of collNames) srcAll[n] = await load(src, n);
  const S = (n: string) => srcAll[n] ?? [];
  const D = (n: string) => load(dst, n);

  const [dstRoles, dstUsers, dstCustomers, dstVendors, dstEmployees, dstWarehouses, dstProjects, dstMaterials, dstCategories] =
    await Promise.all([D("roles"), D("users"), D("customers"), D("vendors"), D("employees"), D("warehouses"), D("projects"), D("materials"), D("categories")]);

  /* ── natural-key maps: local _id -> final live _id ── */
  const byKey = (docs: Document[], fn: (d: Document) => string) => {
    const m = new Map<string, Document>();
    for (const d of docs) {
      const k = fn(d);
      if (k && !m.has(k)) m.set(k, d);
    }
    return m;
  };
  const mkMap = (
    localDocs: Document[], liveDocs: Document[],
    localKey: (d: Document) => string, liveKey: (d: Document) => string, label: string,
  ) => {
    const liveBy = byKey(liveDocs, liveKey);
    const m = new Map<string, unknown>();
    for (const d of localDocs) {
      const hit = liveBy.get(localKey(d));
      m.set(String(d._id), hit?._id ?? d._id);
      tally(`${label}: ${hit ? "matched live" : "missing live"}`);
    }
    return m;
  };
  const projectByPid = byKey(dstProjects.filter((p) => p.projectId), (p) => String(p.projectId));
  const projectFinal = new Map<string, unknown>();
  for (const p of S("projects")) {
    // Name-prefix fallback ONLY for Dream Home: live DH has projectId=null and
    // a shorter name. Other projects match by projectId alone (L13-5 ≠ L13-3).
    const dhHit =
      String(p._id) === DREAM_HOME
        ? dstProjects.find((q) => {
            const a = norm(p.name), b = norm(q.name);
            return a && b && (a.startsWith(b) || b.startsWith(a));
          })
        : undefined;
    const hit = (p.projectId ? projectByPid.get(String(p.projectId)) : undefined) ?? dhHit;
    projectFinal.set(String(p._id), hit?._id ?? p._id);
    if (hit && String(hit._id) !== String(p._id)) tally("projects: remapped to live _id");
  }
  const finalProjectId = (id: unknown) => (id ? projectFinal.get(String(id)) ?? id : id);

  const roleMap = mkMap(S("roles"), dstRoles, (d) => norm(d.name), (d) => norm(d.name), "roles");
  const userMap = mkMap(S("users"), dstUsers, (d) => norm(d.email), (d) => norm(d.email), "users");
  const mapUser = (ref: unknown) => (ref ? userMap.get(String(ref)) ?? ref : ref ?? null);
  const customerMap = mkMap(S("customers"), dstCustomers, (d) => norm(d.companyName), (d) => norm(d.companyName), "customers");
  const gstCustomer = byKey(dstCustomers.filter((d) => d.gst), (d) => norm(d.gst));
  for (const c of S("customers")) {
    const hit = c.gst ? gstCustomer.get(norm(c.gst)) : undefined;
    if (hit && String(customerMap.get(String(c._id))) === String(c._id)) {
      customerMap.set(String(c._id), hit._id);
      tally("customers: matched live by gst (overrides name-miss)");
    }
  }
  const vendorMap = mkMap(S("vendors"), dstVendors, (d) => norm(d.vendorName), (d) => norm(d.vendorName), "vendors");
  const gstVendor = byKey(dstVendors.filter((d) => d.gst), (d) => norm(d.gst));
  for (const v of S("vendors")) {
    const hit = v.gst ? gstVendor.get(norm(v.gst)) : undefined;
    if (hit && String(vendorMap.get(String(v._id))) === String(v._id)) {
      vendorMap.set(String(v._id), hit._id);
      tally("vendors: matched live by gst (overrides name-miss)");
    }
  }
  const employeeMap = mkMap(S("employees"), dstEmployees, (d) => norm(d.name), (d) => norm(d.name), "employees");
  const warehouseMap = mkMap(S("warehouses"), dstWarehouses, (d) => norm(d.name), (d) => norm(d.name), "warehouses");

  /* live PO lookup (by orderNo) for remaining-phase references */
  const dstPos = await D("primaryorders");
  const posByOrderNo = byKey(dstPos, (p) => String(p.orderNo ?? ""));
  const localPoById = new Map(S("primaryorders").map((p) => [String(p._id), p]));
  const finalPoId = (localId: unknown) => {
    const lp = localPoById.get(String(localId));
    return (lp?.orderNo ? posByOrderNo.get(String(lp.orderNo))?._id : undefined) ?? localId;
  };

  /* ── material resolution (same chain as merge-local-operations) ── */
  const catCode = new Map(dstCategories.map((c) => [norm(c.name), String(c.code ?? "").toUpperCase()]));
  const dstByPid = new Map(dstMaterials.map((m) => [String(m.productId), m]));
  const idxAdd = (map: Map<string, Document[]>, k: string, d: Document) => {
    (map.get(k) ?? map.set(k, []).get(k)!).push(d);
  };
  const mByKeyCat = new Map<string, Document[]>(), mByContent = new Map<string, Document[]>();
  const mByLoose = new Map<string, Document[]>(), mByLooseNoCat = new Map<string, Document[]>();
  for (const m of dstMaterials) {
    idxAdd(mByKeyCat, keyOf(m, true), m);
    idxAdd(mByContent, keyOf(m, false), m);
    idxAdd(mByLoose, looseKey(m), m);
    idxAdd(mByLooseNoCat, looseNoCatKey(m), m);
  }
  const matMap = new Map<string, { dst: Document | null; excluded: boolean }>();
  for (const m of S("materials")) {
    const pick = (cands: Document[]): Document | null => {
      if (!cands.length) return null;
      if (cands.length === 1) return cands[0];
      const byPid = cands.find((x) => String(x.productId) === String(m.productId));
      if (byPid) return byPid;
      const code = catCode.get(norm(m.category)) ?? "";
      const chosen =
        (code ? cands.find((x) => String(x.productId).startsWith(`${code}-`)) : undefined) ??
        [...cands].sort((a, b) => String(a.productId).localeCompare(String(b.productId)))[0];
      warnings.push(`Ambiguous live match for ${m.productId}; chose ${chosen.productId}`);
      return chosen;
    };
    let hit: Document | null = pick(mByKeyCat.get(keyOf(m, true)) ?? []);
    if (!hit) hit = pick(mByContent.get(keyOf(m, false)) ?? []);
    if (!hit) {
      const byPid = dstByPid.get(String(m.productId));
      if (byPid && norm(byPid.name).replace(/\s+/g, "") === norm(m.name).replace(/\s+/g, "")) hit = byPid;
    }
    if (!hit) hit = pick(mByLoose.get(looseKey(m)) ?? []);
    if (!hit) hit = pick(mByLooseNoCat.get(looseNoCatKey(m)) ?? []);
    if (!hit) {
      hit = dstByPid.get(String(m.productId)) ?? null;
      if (hit) warnings.push(`ProductId-only fallback for ${m.productId} "${m.name}" -> live "${hit.name}" (${hit.productId})`);
    }
    matMap.set(String(m._id), { dst: hit, excluded: !hit && isQa(m.productId) });
    if (!hit && !isQa(m.productId)) tally(`materials unresolved: ${m.productId}`);
  }
  const resolveMaterial = (ref: unknown, productId?: unknown) => {
    const found = matMap.get(String(ref));
    if (found) return found;
    if (isQa(productId)) return { dst: null, excluded: true };
    return { dst: null, excluded: false };
  };

  type PlanDoc = { coll: string; doc: Document; mode: "insert" | "update" };
  const plans: PlanDoc[] = [];
  const liveIdSet = (docs: Document[]) => new Set(docs.map((d) => String(d._id)));
  const planUpsert = (coll: string, doc: Document, liveDocs: Document[]) => {
    plans.push({ coll, doc, mode: liveIdSet(liveDocs).has(String(doc._id)) ? "update" : "insert" });
  };

  /* ══ masters phase ══ */
  if (PHASE === "masters" || PHASE === "all") {
    const dstRoleIds = liveIdSet(dstRoles);
    for (const r of S("roles")) {
      if (String(roleMap.get(String(r._id))) === String(r._id) && !dstRoleIds.has(String(r._id))) {
        if (dstRoles.some((d) => String(d._id) === String(r._id))) continue;
        plans.push({ coll: "roles", doc: { ...r }, mode: "insert" });
        tally("roles: planned insert");
      }
    }
    const liveUsernames = new Set(dstUsers.map((u) => norm(u.username)));
    const liveEmails = new Set(dstUsers.map((u) => norm(u.email)));
    const liveUserIds = liveIdSet(dstUsers);
    for (const u of S("users")) {
      const isNew = String(userMap.get(String(u._id))) === String(u._id) && !liveUserIds.has(String(u._id));
      if (!isNew) continue;
      if ((u.username && liveUsernames.has(norm(u.username))) || (u.email && liveEmails.has(norm(u.email)))) {
        warnings.push(`User insert skipped (username/email collision live): local ${u._id}`);
        tally("users: skipped collision");
        userMap.set(String(u._id), null);
        continue;
      }
      plans.push({
        coll: "users",
        doc: {
          ...u,
          role: u.role ? roleMap.get(String(u.role)) ?? u.role : u.role,
          assignedProjects: (u.assignedProjects ?? []).map((id: unknown) => finalProjectId(id)),
          createdBy: u.createdBy ? mapUser(u.createdBy) : u.createdBy,
        },
        mode: "insert",
      });
      tally("users: planned insert");
    }
    const insertMissing = (coll: string, localDocs: Document[], liveDocs: Document[], map: Map<string, unknown>, label: string) => {
      const ids = liveIdSet(liveDocs);
      for (const d of localDocs) {
        if (String(map.get(String(d._id))) === String(d._id) && !ids.has(String(d._id))) {
          plans.push({ coll, doc: { ...d, ...(d.createdBy ? { createdBy: mapUser(d.createdBy) } : {}) }, mode: "insert" });
          tally(`${label}: planned insert`);
        }
      }
    };
    insertMissing("customers", S("customers"), dstCustomers, customerMap, "customers");
    insertMissing("vendors", S("vendors"), dstVendors, vendorMap, "vendors");
    insertMissing("employees", S("employees"), dstEmployees, employeeMap, "employees");
    insertMissing("warehouses", S("warehouses"), dstWarehouses, warehouseMap, "warehouses");
  }

  /* ══ remaining phase ══ */
  const pushedReceiptIds = new Set<string>();
  const pushedInvoiceIds = new Set<string>();
  if (PHASE === "remaining" || PHASE === "all") {
    const isDhPo = (po: Document | undefined) => !INCLUDE_DH && !!po && String(po.project ?? "") === DREAM_HOME;
    const remapLines = (lines: Document[]): Document[] | null => {
      const out: Document[] = [];
      for (const l of lines ?? []) {
        const r = resolveMaterial(l.material ?? l.product, l.productId);
        if (!r.dst) return null;
        out.push({ ...l, ...(l.material ? { material: r.dst._id, productId: r.dst.productId } : {}), ...(l.product ? { product: r.dst._id } : {}) });
      }
      return out;
    };

    const liveReceipts = await D("deliveryreceipts");
    for (const dr of S("deliveryreceipts")) {
      const lp = localPoById.get(String(dr.primaryOrder));
      if (isDhPo(lp)) { tally("deliveryreceipts: skipped Dream Home"); continue; }
      const lines = remapLines(dr.lines ?? []);
      if (!lines) { tally("deliveryreceipts: skipped unresolved material"); continue; }
      const doc = { ...dr, primaryOrder: finalPoId(dr.primaryOrder), lines, createdBy: mapUser(dr.createdBy) };
      planUpsert("deliveryreceipts", doc, liveReceipts);
      pushedReceiptIds.add(String(dr._id));
    }

    const liveInvoices = await D("vendorinvoices");
    for (const vi of S("vendorinvoices")) {
      const lp = localPoById.get(String(vi.primaryOrder));
      if (isDhPo(lp)) { tally("vendorinvoices: skipped Dream Home"); continue; }
      const lines = remapLines((vi.lines ?? []).map((l: Document) => ({ ...l, material: l.product })));
      if (!lines) { tally("vendorinvoices: skipped unresolved material"); continue; }
      const clash = liveInvoices.find(
        (d) => String(d._id) !== String(vi._id) && String(d.invoiceNo) === String(vi.invoiceNo) &&
          String(vendorMap.get(String(vi.vendor)) ?? vi.vendor) === String(d.vendor),
      );
      if (clash) { warnings.push(`VendorInvoice skipped (vendor+invoiceNo exists live): ${vi.invoiceNo}`); tally("vendorinvoices: skipped duplicate"); continue; }
      const doc: Document = {
        ...vi,
        vendor: vendorMap.get(String(vi.vendor)) ?? vi.vendor,
        primaryOrder: vi.primaryOrder ? finalPoId(vi.primaryOrder) : vi.primaryOrder,
        lines: lines.map((l) => { const { material, productId, ...rest } = l; void productId; return { ...rest, product: material }; }),
        postedBy: vi.postedBy ? mapUser(vi.postedBy) : vi.postedBy,
        createdBy: mapUser(vi.createdBy),
      };
      if (typeof vi.receivedBy === "string" && /^[0-9a-f]{24}$/i.test(vi.receivedBy)) doc.receivedBy = mapUser(vi.receivedBy);
      if (vi.deliveryReceipt && !pushedReceiptIds.has(String(vi.deliveryReceipt))) delete doc.deliveryReceipt;
      planUpsert("vendorinvoices", doc, liveInvoices);
      pushedInvoiceIds.add(String(vi._id));
    }

    const liveTransfers = await D("stocktransfers");
    for (const st of S("stocktransfers")) {
      if (!INCLUDE_DH && (String(st.fromProject ?? "") === DREAM_HOME || String(st.toProject ?? "") === DREAM_HOME)) {
        tally("stocktransfers: skipped Dream Home"); continue;
      }
      const lines = remapLines(st.lines ?? []);
      if (!lines) { tally("stocktransfers: skipped unresolved material"); continue; }
      if (liveTransfers.some((d) => String(d._id) !== String(st._id) && String(d.transferNo) === String(st.transferNo))) {
        tally("stocktransfers: skipped duplicate transferNo"); continue;
      }
      planUpsert("stocktransfers", {
        ...st,
        fromProject: finalProjectId(st.fromProject),
        toProject: finalProjectId(st.toProject),
        lines,
        createdBy: mapUser(st.createdBy),
      }, liveTransfers);
    }

    const liveBoq = await D("boqitems");
    for (const b of S("boqitems")) {
      if (!INCLUDE_DH && String(b.project ?? "") === DREAM_HOME) { tally("boqitems: skipped Dream Home"); continue; }
      planUpsert("boqitems", { ...b, project: finalProjectId(b.project), createdBy: mapUser(b.createdBy) }, liveBoq);
    }

    const liveShortages = await D("materialshortages");
    for (const sh of S("materialshortages")) {
      if (!INCLUDE_DH && String(sh.project ?? "") === DREAM_HOME) { tally("materialshortages: skipped Dream Home"); continue; }
      const r = resolveMaterial(sh.material, sh.productId);
      if (!r.dst) { tally("materialshortages: skipped unresolved material"); continue; }
      planUpsert("materialshortages", {
        ...sh, project: finalProjectId(sh.project), material: r.dst._id, productId: r.dst.productId,
        createdBy: mapUser(sh.createdBy),
      }, liveShortages);
    }

    /* counters: never move a sequence backwards */
    const liveCounters = await D("counters");
    const liveSeq = new Map(liveCounters.map((c) => [String(c._id), Number(c.seq ?? 0)]));
    for (const c of S("counters")) {
      const finalSeq = Math.max(Number(c.seq ?? 0), liveSeq.get(String(c._id)) ?? -Infinity);
      if (!liveSeq.has(String(c._id))) {
        plans.push({ coll: "counters", doc: { ...c, seq: finalSeq }, mode: "insert" });
        tally("counters: planned insert");
      } else if (finalSeq !== liveSeq.get(String(c._id))) {
        plans.push({ coll: "counters", doc: { _id: c._id, seq: finalSeq }, mode: "update" });
        tally("counters: planned raise");
      }
    }
  }

  /* ── report (no document contents, no PII) ── */
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const report = {
    source: SOURCE_DB, target: TARGET_DB, phase: PHASE, applied: APPLY, includeDreamHome: INCLUDE_DH,
    counts: Object.fromEntries(counts), warnings,
    planned: plans.map((p) => ({ coll: p.coll, mode: p.mode, _id: String(p.doc._id) })),
  };
  console.log("── plan ──");
  for (const [k, n] of [...counts].sort()) console.log(`  ${String(n).padStart(4)}  ${k}`);
  if (warnings.length) console.log(`\nwarnings (${warnings.length}):\n  ${warnings.slice(0, 40).join("\n  ")}${warnings.length > 40 ? `\n  …and ${warnings.length - 40} more` : ""}`);

  if (!APPLY) {
    const dir = path.join(__dirname, "..", "..", "backups");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `push-remaining-${PHASE}-${TARGET_DB}-${stamp}-dryrun.json`);
    writeFileSync(file, JSON.stringify(report, null, 2));
    console.log(`\nDry run — nothing written. Report: ${file}`);
    await srcClient.close(); await dstClient.close();
    return;
  }

  /* ── apply ── */
  console.log("\n── applying ──");
  for (const p of plans) {
    try {
      if (p.mode === "insert") await dst.collection(p.coll).insertOne(p.doc);
      else await dst.collection(p.coll).updateOne({ _id: p.doc._id }, { $set: stripId(p.doc) });
    } catch (err) {
      warnings.push(`Write failed ${p.coll} ${String(p.doc._id)}: ${(err as Error).message}`);
      tally(`${p.coll}: write failed`);
    }
  }
  console.log(`  planned writes done: ${plans.length}`);

  if (PHASE === "remaining" || PHASE === "all") {
    /* PO.invoiceId patch for pushed vendor invoices */
    let patched = 0;
    for (const id of pushedInvoiceIds) {
      const vi = S("vendorinvoices").find((v) => String(v._id) === id);
      const lp = vi?.primaryOrder ? localPoById.get(String(vi.primaryOrder)) : undefined;
      if (!vi || !lp || String(lp.invoiceId ?? "") !== String(vi._id)) continue;
      const res = await dst.collection("primaryorders").updateOne(
        { _id: finalPoId(lp._id) }, { $set: { invoiceId: new ObjectId(String(vi._id)) } },
      );
      if (res.modifiedCount) patched++;
    }
    tally("primaryorders: invoiceId patched", patched);

    /* site-log deliveryReceipt refs for receipts pushed in this run */
    let sitePatched = 0;
    for (const s of S("projectsitelogs")) {
      if (!s.deliveryReceipt || !pushedReceiptIds.has(String(s.deliveryReceipt))) continue;
      const res = await dst.collection("projectsitelogs").updateOne(
        { _id: s._id }, { $set: { deliveryReceipt: s.deliveryReceipt } },
      );
      if (res.modifiedCount) sitePatched++;
    }
    tally("projectsitelogs: deliveryReceipt patched", sitePatched);

    /* auditlogs: insert-only history, recordId remapped where the target was merged */
    const globalIdMap = new Map<string, unknown>();
    const addMap = (m: Map<string, unknown>) => { for (const [k, v] of m) if (v) globalIdMap.set(k, v); };
    addMap(userMap); addMap(customerMap); addMap(vendorMap); addMap(employeeMap);
    addMap(roleMap); addMap(warehouseMap); addMap(projectFinal);
    for (const [lid, r] of matMap) if (r.dst) globalIdMap.set(lid, r.dst._id);
    const liveAuditIds = liveIdSet(await D("auditlogs"));
    const auditDocs: Document[] = [];
    for (const a of S("auditlogs")) {
      if (liveAuditIds.has(String(a._id))) continue;
      const doc: Document = { ...a };
      if (a.user) doc.user = mapUser(a.user);
      if (a.recordId) {
        const mapped = globalIdMap.get(String(a.recordId));
        if (mapped) doc.recordId = a.recordId instanceof ObjectId ? mapped : String(mapped);
      }
      auditDocs.push(doc);
    }
    let auditInserted = 0;
    for (let i = 0; i < auditDocs.length; i += 500) {
      try {
        const r = await dst.collection("auditlogs").insertMany(auditDocs.slice(i, i + 500), { ordered: false });
        auditInserted += r.insertedCount;
      } catch (err) {
        const bw = err as { writeErrors?: Array<unknown> };
        tally("auditlogs: batch errors", bw.writeErrors?.length ?? 1);
      }
    }
    tally("auditlogs: inserted", auditInserted);

    /* audit recordId patch: non-DH docs adopted under a live _id (their local
       _id no longer exists live). DH docs keep local _ids on insert/renumber,
       so their audit recordIds already resolve and are excluded here. */
    {
      const [livePosNow, liveChNow, liveGrnNow] = await Promise.all([D("primaryorders"), D("challans"), D("grns")]);
      const byOrder = new Map(livePosNow.map((p) => [String(p.orderNo), p]));
      const byChNo = new Map(liveChNow.map((c) => [String(c.challanNo), c]));
      const byGrnNo = new Map(liveGrnNow.map((g) => [String(g.grnNo), g]));
      const idMap = new Map<string, unknown>();
      const livePoIds = new Set(livePosNow.map((p) => String(p._id)));
      for (const p of S("primaryorders")) {
        if (String(p.project ?? "") === DREAM_HOME || livePoIds.has(String(p._id))) continue;
        const hit = p.orderNo ? byOrder.get(String(p.orderNo)) : undefined;
        if (hit) idMap.set(String(p._id), hit._id);
      }
      const liveChIds = new Set(liveChNow.map((c) => String(c._id)));
      for (const c of S("challans")) {
        if (String(c.project ?? "") === DREAM_HOME || liveChIds.has(String(c._id))) continue;
        const finalNo = String(c.challanNo) === "CH-0004" ? "CH-0009" : String(c.challanNo);
        const hit = byChNo.get(finalNo);
        if (hit) idMap.set(String(c._id), hit._id);
      }
      const liveGrnIds = new Set(liveGrnNow.map((g) => String(g._id)));
      for (const g of S("grns")) {
        if (String(g.project ?? "") === DREAM_HOME || liveGrnIds.has(String(g._id))) continue;
        const hit = g.grnNo ? byGrnNo.get(String(g.grnNo)) : undefined;
        if (hit) idMap.set(String(g._id), hit._id);
      }
      let auditPatched = 0;
      if (idMap.size) {
        for (const a of await D("auditlogs")) {
          const mapped = a.recordId ? idMap.get(String(a.recordId)) : undefined;
          if (!mapped || String(mapped) === String(a.recordId)) continue;
          const val = a.recordId instanceof ObjectId ? mapped : String(mapped);
          await dst.collection("auditlogs").updateOne({ _id: a._id }, { $set: { recordId: val } });
          auditPatched++;
        }
      }
      tally("auditlogs: recordId patched", auditPatched);
    }

    /* missing indexes on touched collections (+ categories/challans) */
    const touched = [...new Set([...plans.map((p) => p.coll), "categories", "challans"])];
    for (const coll of touched) {
      const localIdx = await src.collection(coll).indexes().catch(() => []);
      const liveIdx = await dst.collection(coll).indexes().catch(() => []);
      const liveNames = new Set(liveIdx.map((i) => i.name));
      for (const idx of localIdx) {
        if (idx.name === "_id_" || liveNames.has(idx.name)) continue;
        const opts: Record<string, unknown> = { ...(idx as unknown as Record<string, unknown>) };
        delete opts.key; delete opts.v; delete opts.ns;
        if (opts.unique) {
          const docs = await D(coll);
          const seen = new Set<string>();
          let dup = false;
          for (const d of docs) {
            const sig = Object.keys(idx.key as object).map((f) => String(d[f] ?? null)).join("|");
            if (seen.has(sig)) { dup = true; break; }
            seen.add(sig);
          }
          if (dup) { warnings.push(`Skip unique index ${coll}.${idx.name}: duplicate keys live`); continue; }
        }
        try {
          await dst.collection(coll).createIndex(idx.key, { ...opts, name: idx.name });
          tally(`indexes created: ${coll}.${idx.name}`);
        } catch (err) {
          warnings.push(`Index ${coll}.${idx.name} failed: ${(err as Error).message}`);
        }
      }
    }
  }

  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `push-remaining-${PHASE}-${TARGET_DB}-${stamp}-applied.json`);
  report.applied = true;
  report.counts = Object.fromEntries(counts);
  report.warnings = warnings;
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nDone. Report: ${file}`);
  await srcClient.close();
  await dstClient.close();
}

main().catch((err) => {
  console.error(`PUSH FAILED: ${(err as Error).message}`);
  process.exit(1);
});
