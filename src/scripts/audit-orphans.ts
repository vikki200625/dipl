/**
 * READ-ONLY orphan audit (live + local): find dangling references of the
 * kind left behind by the 2026-12-14 cleanups — site logs whose PO/receipt/
 * material is gone, invoices pointing at deleted POs/receipts, receipts
 * pointing at deleted POs, and lines/rows referencing missing materials,
 * projects or vendors. Writes a JSON report to backups/; touches nothing.
 *
 *   SOURCE_URI='mongodb+srv://…/firesafe' LOCAL_URI='mongodb://127.0.0.1:27017' \
 *     npx tsx src/scripts/audit-orphans.ts
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db } from "mongodb";

const TARGETS = [
  { label: "live", uri: process.env.SOURCE_URI ?? "", dbName: process.env.SOURCE_DB ?? "firesafe" },
  { label: "local", uri: process.env.LOCAL_URI ?? "", dbName: process.env.TARGET_DB ?? "dipl_local" },
];
if (!TARGETS[0].uri) throw new Error("SOURCE_URI is required (live)");
if (!TARGETS[1].uri) throw new Error("LOCAL_URI is required (local)");

const idStr = (v: unknown): string => (v == null ? "" : String((v as { toString: () => string }).toString()));

async function audit(db: Db, label: string) {
  const report: Record<string, unknown> = { db: label, dangling: {}, siteLogsByMissingPo: [] as unknown[] };
  const dangling = report.dangling as Record<string, { count: number; samples: string[] }>;
  const note = (key: string, sample: string) => {
    const e = dangling[key] ?? (dangling[key] = { count: 0, samples: [] });
    e.count++;
    if (e.samples.length < 8 && sample) e.samples.push(sample);
  };

  const idSets = new Map<string, Set<string>>();
  for (const coll of ["materials", "products", "projects", "vendors", "primaryorders", "purchaseorders", "deliveryreceipts", "vendorinvoices", "users", "warehouses"]) {
    const docs = await db.collection(coll).find({}, { projection: { _id: 1 } }).toArray();
    idSets.set(coll, new Set(docs.map((d) => String(d._id))));
  }
  const exists = (coll: string, id: unknown) => !id || idSets.get(coll)?.has(idStr(id)) === true;

  /* --- projectsitelogs ------------------------------------------------ */
  const poNos = new Set<string>();
  for (const o of await db.collection("primaryorders").find({}, { projection: { orderNo: 1 } }).toArray()) if (o.orderNo) poNos.add(String(o.orderNo));
  for (const o of await db.collection("purchaseorders").find({}, { projection: { poNumber: 1, orderNo: 1, number: 1 } }).toArray()) {
    for (const k of ["poNumber", "orderNo", "number"]) if (o[k]) poNos.add(String(o[k]));
  }
  const siteLogs = await db.collection("projectsitelogs").find({}).toArray();
  const byMissingPo = new Map<string, { logs: number; qty: number; value: number; statuses: Record<string, number> }>();
  for (const s of siteLogs) {
    const tag = `${s.productId ?? ""} type=${s.type ?? ""}`;
    if (s.material && !exists("materials", s.material)) note("sitelogs.material missing", tag);
    if (s.project && !exists("projects", s.project)) note("sitelogs.project missing", tag);
    if (s.deliveryReceipt && !exists("deliveryreceipts", s.deliveryReceipt)) note("sitelogs.deliveryReceipt missing", tag);
    const ref = String(s.referenceNo ?? "").trim();
    if (ref && /PO-|DIPL\s*-/i.test(ref) && !poNos.has(ref)) {
      const g = byMissingPo.get(ref) ?? { logs: 0, qty: 0, value: 0, statuses: {} };
      g.logs++;
      g.qty += Number(s.quantity) || 0;
      g.value += Number(s.value) || 0;
      const st = String(s.deliveryStatus ?? s.type ?? "?");
      g.statuses[st] = (g.statuses[st] ?? 0) + 1;
      byMissingPo.set(ref, g);
    }
  }
  report.siteLogsByMissingPo = [...byMissingPo.entries()]
    .map(([referenceNo, g]) => ({ referenceNo, ...g, value: Math.round(g.value * 100) / 100 }))
    .sort((a, b) => b.value - a.value);
  report.siteLogsTotal = siteLogs.length;

  /* --- vendorinvoices -------------------------------------------------- */
  for (const v of await db.collection("vendorinvoices").find({}).toArray()) {
    const tag = `${v.invoiceNo ?? v._id}`;
    if (v.primaryOrder && !exists("primaryorders", v.primaryOrder)) note("invoices.primaryOrder missing", tag);
    if (v.purchaseOrder && !exists("purchaseorders", v.purchaseOrder)) note("invoices.purchaseOrder missing", tag);
    if (v.deliveryReceipt && !exists("deliveryreceipts", v.deliveryReceipt)) note("invoices.deliveryReceipt missing", tag);
    if (v.vendor && !exists("vendors", v.vendor)) note("invoices.vendor missing", tag);
    for (const l of v.lines ?? []) {
      const coll = l.itemModel === "Product" ? "products" : "materials";
      if (l.product && !exists(coll, l.product)) note(`invoices.lines.product missing (${coll})`, `${tag} qty=${l.quantity}`);
      if (l.primaryOrderLine) {
        const po = v.primaryOrder ? await db.collection("primaryorders").findOne({ _id: v.primaryOrder }, { projection: { lines: 1 } }) : null;
        if (!po || !(po.lines ?? []).some((pl: Document) => pl.lineId === l.primaryOrderLine)) note("invoices.lines.primaryOrderLine not on PO", tag);
      }
    }
  }

  /* --- deliveryreceipts ----------------------------------------------- */
  for (const r of await db.collection("deliveryreceipts").find({}).toArray()) {
    const tag = `${r.challanNumber ?? r._id}`;
    if (r.primaryOrder && !exists("primaryorders", r.primaryOrder)) note("receipts.primaryOrder missing", tag);
    for (const inv of r.invoices ?? []) if (!exists("vendorinvoices", inv)) note("receipts.invoices[] missing", tag);
    for (const l of r.lines ?? []) if (l.material && !exists("materials", l.material)) note("receipts.lines.material missing", `${tag} ${l.productId ?? ""}`);
  }

  /* --- primaryorders / purchaseorders ---------------------------------- */
  for (const o of await db.collection("primaryorders").find({}).toArray()) {
    const tag = `${o.orderNo ?? o._id}`;
    if (o.vendor && !exists("vendors", o.vendor)) note("primaryorders.vendor missing", tag);
    if (o.project && !exists("projects", o.project)) note("primaryorders.project missing", tag);
    for (const l of o.lines ?? []) if (l.material && !exists("materials", l.material)) note("primaryorders.lines.material missing", `${tag} ${l.productId ?? ""}`);
  }

  /* --- generic project/material refs ----------------------------------- */
  const scans: Array<[string, Array<[string, string]>]> = [
    ["challans", [["project", "projects"]]],
    ["grns", [["project", "projects"]]],
    ["boqitems", [["project", "projects"]]],
    ["materialshortages", [["project", "projects"], ["material", "materials"]]],
    ["projectmaterials", [["project", "projects"], ["product", "materials"]]],
    ["stocklots", [["material", "materials"]]],
    ["inventorylogs", [["material", "materials"]]],
    ["stocktransfers", [["project", "projects"]]],
    ["tasks", [["project", "projects"]]],
    ["purchaseorders", [["project", "projects"]]],
  ];
  for (const [coll, refs] of scans) {
    let docs: Document[] = [];
    try { docs = await db.collection(coll).find({}).toArray(); } catch { continue; }
    for (const d of docs) {
      for (const [field, target] of refs) {
        if (d[field] && !exists(target, d[field])) note(`${coll}.${field} missing`, `${d[field]}`);
      }
    }
  }

  console.log(`\n=== ${label.toUpperCase()} (${db.databaseName}) ===`);
  console.log(`site logs total: ${report.siteLogsTotal}`);
  const orphanPo = report.siteLogsByMissingPo as Array<{ referenceNo: string; logs: number; qty: number; value: number }>;
  const orphanValue = orphanPo.reduce((s, x) => s + x.value, 0);
  console.log(`site logs whose PO no longer exists: ${orphanPo.reduce((s, x) => s + x.logs, 0)} logs across ${orphanPo.length} missing POs, value ₹${orphanValue.toLocaleString("en-IN")}`);
  for (const x of orphanPo.slice(0, 25)) console.log(`  ${x.referenceNo}: ${x.logs} logs, qty ${x.qty}, value ₹${x.value.toLocaleString("en-IN")}`);
  const danglingTotal = Object.values(dangling).reduce((s, e) => s + e.count, 0);
  console.log(`other dangling references: ${danglingTotal}`);
  for (const [k, e] of Object.entries(dangling)) console.log(`  ${k}: ${e.count}  e.g. ${e.samples.slice(0, 3).join(" | ")}`);
  return report;
}

async function main() {
  const reports: Record<string, unknown> = {};
  for (const t of TARGETS) {
    const client = new MongoClient(t.uri);
    await client.connect();
    try {
      reports[t.label] = await audit(client.db(t.dbName), t.label);
    } finally {
      await client.close();
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `orphan-audit-${stamp}.json`);
  writeFileSync(file, JSON.stringify(reports, null, 2));
  console.log(`\nFull report: ${file}`);
}

type Document = Record<string, any>;

main().catch((err) => {
  console.error(`AUDIT FAILED: ${(err as Error).message}`);
  process.exit(1);
});
