/**
 * Import the revised SKU list (SKU LIST DT29.12.2026.xlsx, Sheet2) into ONE
 * database (MONGODB_URI): VALVES rows -> category "Valves" (VLV codes,
 * restarted from VLV-001), M.S PIPE FITTING rows -> category
 * "M.S PIPE FITTING ELBOW / FLANGE / REDUCER" (MPF codes). Purchase rate
 * (where given) becomes the material's MRP and its opening stock-log price.
 * Rows already present (same name|size|make|unit|category) are skipped.
 * Each new material gets an empty InventoryLog, mirroring the create API.
 * Dry-run by default; --apply writes. Assumes old Valves items were already
 * deleted (delete-valve-category.ts) — aborts if Valves is non-empty unless
 * --allow-nonempty-valves is passed (counter reset only happens when empty).
 *   MONGODB_URI='…' npx tsx src/scripts/import-sku-list.ts --apply --confirm=import-sku-list
 */
import path from "node:path";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import { connectDB } from "@/server/db/connection";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { Category } from "@/server/models/category";
import { User } from "@/server/models/user";
import { allocateMaterialCode } from "@/server/services/material-code";
import { createAuditLog } from "@/lib/audit";

const APPLY = process.argv.includes("--apply");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const SKU_XLSX = process.env.SKU_XLSX ?? "/home/vikki/Downloads/SKU LIST DT29.12.2026.xlsx";
if (APPLY && CONFIRM !== "import-sku-list") throw new Error("Refusing to write: pass --confirm=import-sku-list");

const VALVES_CATEGORY = "Valves";
const MS_CATEGORY = "M.S PIPE FITTING ELBOW / FLANGE / REDUCER";

interface Row {
  sr: string;
  name: string;
  size: string;
  unit: string;
  rate: number;
  category: string;
  billingType: "billable" | "non-billable";
  make: string;
}

function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "string") return String(v);
  if (typeof v === "object" && "richText" in v && Array.isArray(v.richText)) return v.richText.map((t) => t.text).join("");
  return String(v);
}

async function readRows(): Promise<Row[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(SKU_XLSX);
  const ws = wb.getWorksheet("Sheet2") ?? wb.worksheets[0];
  if (!ws) throw new Error("No worksheet in SKU list");
  const rows: Row[] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const c = (i: number) => cellText(row.getCell(i).value).trim();
    const name = c(2);
    if (!name || /^description$/i.test(name)) return;
    const sheetCat = c(6).toUpperCase();
    const category = sheetCat.includes("VALVE") ? VALVES_CATEGORY : MS_CATEGORY;
    rows.push({
      sr: c(1),
      name: name.replace(/\s+/g, " "),
      size: c(3),
      unit: c(4) || "Nos",
      rate: Number(c(5)) || 0,
      category,
      billingType: /NON/i.test(c(7)) ? "non-billable" : "billable",
      make: c(8),
    });
  });
  return rows;
}

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const dedupKey = (r: { name: string; size: string; make: string; unit: string; category: string }) =>
  [r.name, r.size, r.make, "", r.unit, r.category].map(norm).join("|");

async function main() {
  await connectDB();
  const dbName = mongoose.connection.db?.databaseName;
  const rows = await readRows();
  const valvesExisting = await Material.countDocuments({ category: VALVES_CATEGORY });

  // Ensure the MS category exists (code MPF) so allocation works on DBs without it.
  const msCat = await Category.findOne({ name: MS_CATEGORY }).lean();
  // Existing catalogue keys for dedup (normalised like the unique index).
  const existing = await Material.find({}).select("name size make modelNo unit category").lean();
  const existingKeys = new Set(existing.map((m) => dedupKey(m as never)));

  const seen = new Set<string>();
  const toCreate: Row[] = [];
  const skipped: string[] = [];
  for (const r of rows) {
    const k = dedupKey(r);
    if (seen.has(k) || existingKeys.has(k)) {
      skipped.push(`${r.sr}: ${r.name} | ${r.size} | ${r.make} (${r.category})`);
      seen.add(k);
      continue;
    }
    seen.add(k);
    toCreate.push(r);
  }

  const byCat = new Map<string, Row[]>();
  for (const r of toCreate) byCat.set(r.category, [...(byCat.get(r.category) ?? []), r]);

  console.log(`DB=${dbName} · sheet rows=${rows.length} · to create=${toCreate.length} · skipped=${skipped.length}`);
  for (const [cat, list] of byCat) console.log(`  ${cat}: ${list.length} items`);
  if (skipped.length) console.log(`  skipped (already exists / dup in sheet):\n${skipped.slice(0, 10).map((s) => `    ${s}`).join("\n")}${skipped.length > 10 ? `\n    … +${skipped.length - 10} more` : ""}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}${valvesExisting ? ` · WARNING Valves currently has ${valvesExisting} items (counter reset will be SKIPPED)` : ""}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written.");
    await mongoose.disconnect();
    return;
  }
  if (valvesExisting > 0) throw new Error(`Refusing: category "${VALVES_CATEGORY}" still has ${valvesExisting} items — delete them first (delete-valve-category.ts).`);

  if (!msCat) {
    await Category.create({ name: MS_CATEGORY, code: "MPF", description: "", isDeleted: false });
    console.log(`  category "${MS_CATEGORY}" created (code MPF)`);
  }
  // Restart VLV numbering from 001 now that the category is empty.
  await mongoose.connection.db!.collection<{ _id: string; seq: number }>("counters").deleteOne({ _id: "material_code_VLV" });
  console.log("  VLV counter reset (next codes start at VLV-001)");

  const admin = await User.findOne({ email: "admin@dipl.in" }).select("_id").lean<{ _id: mongoose.Types.ObjectId }>();
  const created: string[] = [];
  for (const r of toCreate) {
    const productId = await allocateMaterialCode(r.category);
    const mat = await Material.create({
      productId,
      name: r.name,
      size: r.size,
      make: r.make,
      modelNo: "",
      unit: r.unit,
      category: r.category,
      subCategory: undefined,
      sheet: r.category,
      billingType: r.billingType,
      mrp: r.rate || 0,
      minStock: 0,
      isActive: true,
      specs: {},
    });
    await InventoryLog.create({
      material: mat._id,
      productId: mat.productId,
      sheet: r.category,
      quantity: 0,
      quantityToDispatch: 0,
      purchasePrice: r.rate || 0,
      totalValue: 0,
      addedAt: new Date(),
    });
    created.push(productId);
  }
  await createAuditLog({
    userId: admin?._id?.toString() ?? "",
    action: "create",
    module: "materials",
    recordId: new mongoose.Types.ObjectId().toString(),
    newValue: {
      source: path.basename(SKU_XLSX),
      created: created.length,
      skipped: skipped.length,
      byCategory: Object.fromEntries([...byCat.entries()].map(([k, v]) => [k, v.length])),
      firstCodes: created.slice(0, 3),
      lastCodes: created.slice(-3),
    },
  });
  console.log(`Done. Created ${created.length} materials (${created[0] ?? "-"} … ${created[created.length - 1] ?? "-"}).`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`IMPORT FAILED: ${(err as Error).message}`);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
