/**
 * Align the CPVC catalogue with the Supreme ex-factory price list
 * (SUPREME FIRE MRP LIST, w.e.f. 01/08/2026 — 137 items: 7 pipes + 130 fittings):
 *
 *  - CPVC-001…137 are matched 1:1 in list order (content-checked by
 *    name|size, tolerating the DB's "CPVC " name prefix) and get `mrp`
 *    set to the sheet rate (2dp).
 *  - CPVC-119 / CPVC-123 are renamed to the sheet wording (drops the
 *    stray "(SOCKET)" / "(SPIGOT)" suffixes only they carry).
 *  - CPVC-138 ("Reducer Bushing 2 1/2 X 3/4") is not in the list at all —
 *    deactivated (isActive=false). It has a PO-line reference, so it is
 *    NOT hard-deleted here; deactivation keeps that history readable.
 *
 * Safety: refuses if the sheet does not parse to exactly 137 rated items
 * or any CPVC-001…137 content does not match its sheet row; dumps the full
 * documents it touches to backups/ before writing. Dry-run by default.
 * Write with:
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *   MRP_XLSX='/path/to/SUPREME FIRE MRP LIST 01.08.2026.xlsx' \
 *     npx tsx src/scripts/align-cpvc-mrp-list.ts --apply --confirm=firesafe
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId } from "mongodb";
import ExcelJS from "exceljs";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";
const MRP_XLSX = process.env.MRP_XLSX ?? "";

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (!MRP_XLSX) throw new Error("MRP_XLSX is required (path to the Supreme MRP .xlsx)");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const r2 = (n: number) => Math.round(n * 100) / 100;
const collapse = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");
const normName = (v: unknown) => {
  let n = collapse(v).toLowerCase();
  if (n.startsWith("cpvc ")) n = n.slice(5).trim();
  return n;
};

interface MrpItem {
  desc: string;
  size: string;
  rate: number;
}

function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  if (typeof v === "object" && "richText" in v && Array.isArray(v.richText))
    return v.richText.map((t) => t.text).join("");
  return String(v);
}

async function readList(): Promise<MrpItem[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(MRP_XLSX);
  const ws = wb.getWorksheet("Table 1") ?? wb.worksheets[0];
  if (!ws) throw new Error("No worksheet in MRP file");
  const items: MrpItem[] = [];
  let desc = "";
  ws.eachRow({ includeEmpty: false }, (row) => {
    const a = row.getCell(1).value;
    if (typeof a !== "number" || !Number.isInteger(a)) return;
    const d = collapse(cellText(row.getCell(2).value));
    if (d) desc = d;
    const size = collapse(cellText(row.getCell(3).value));
    const rate = Number(row.getCell(4).value);
    if (!desc || !size || !Number.isFinite(rate) || !(rate > 0))
      throw new Error(`Bad MRP row sr=${a}: desc="${desc}" size="${size}" rate=${String(rate)}`);
    items.push({ desc, size, rate: r2(rate) });
  });
  if (items.length !== 137) throw new Error(`Refusing: expected 137 MRP items, parsed ${items.length}.`);
  return items;
}

async function main() {
  const items = await readList();
  const client = new MongoClient(TARGET_URI);
  await client.connect();
  const db = client.db(TARGET_DB);
  const mats = db.collection("materials");

  const byPid = new Map<string, Record<string, unknown>>();
  for (let i = 1; i <= 138; i++) {
    const pid = `CPVC-${String(i).padStart(3, "0")}`;
    const m = await mats.findOne({ productId: pid });
    if (m) byPid.set(pid, m as Record<string, unknown>);
  }

  const renames = new Map<string, string>();
  const updates: Array<{ productId: string; _id: ObjectId; mrp: number; newName?: string }> = [];
  for (let i = 0; i < 137; i++) {
    const pid = `CPVC-${String(i + 1).padStart(3, "0")}`;
    const item = items[i];
    const m = byPid.get(pid);
    if (!m) throw new Error(`Refusing: ${pid} missing from ${TARGET_DB}.`);
    let dbName = normName(m.name);
    if (pid === "CPVC-119") dbName = dbName.replace(/\s*\(socket\)$/, "");
    if (pid === "CPVC-123") dbName = dbName.replace(/\s*\(spigot\)$/, "");
    if (dbName !== normName(item.desc) || collapse(m.size) !== item.size)
      throw new Error(
        `Refusing: ${pid} content mismatch — DB ("${String(m.name)}" | "${String(m.size)}") vs sheet ("${item.desc}" | "${item.size}").`,
      );
    const newName = `CPVC ${item.desc}`;
    if (String(m.name) !== newName) renames.set(pid, newName);
    updates.push({ productId: pid, _id: m._id as ObjectId, mrp: item.rate, ...(String(m.name) !== newName ? { newName } : {}) });
  }

  const extra = byPid.get("CPVC-138");
  const deactivate138 = !!extra && extra.isActive !== false;

  console.log(`Target ${TARGET_DB}: sheet ${items.length} items -> CPVC-001…137`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}`);
  console.log(`  renames: ${[...renames.entries()].map(([p, n]) => `${p} -> "${n}"`).join("; ") || "none"}`);
  console.log(`  CPVC-138 deactivate: ${deactivate138 ? "yes (active -> inactive)" : extra ? "already inactive" : "not present"}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `align-cpvc-mrp-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      { target: TARGET_DB, applied: APPLY, items, renames: Object.fromEntries(renames), deactivate138, docs: Object.fromEntries(byPid) },
      null,
      2,
    ),
  );
  console.log(`Backup/report (full docs): ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written. Re-run with --apply to write mrp/names.");
    await client.close();
    return;
  }

  console.log("\n── applying ──");
  let mrpSet = 0;
  for (const u of updates) {
    const res = await mats.updateOne(
      { _id: u._id },
      { $set: u.newName ? { mrp: u.mrp, name: u.newName } : { mrp: u.mrp } },
    );
    if (res.modifiedCount) mrpSet++;
  }
  console.log(`  mrp set/changed on ${mrpSet} of ${updates.length} materials`);
  if (deactivate138) {
    const res = await mats.updateOne({ productId: "CPVC-138" }, { $set: { isActive: false } });
    console.log(`  CPVC-138 deactivated: ${res.modifiedCount}`);
  }
  console.log(`\nDone. Report: ${file}`);
  await client.close();
}

main().catch((err) => {
  console.error(`ALIGN FAILED: ${(err as Error).message}`);
  process.exit(1);
});
