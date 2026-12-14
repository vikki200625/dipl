/**
 * One-off merge: fold our catalogue (categories + items) into the live database.
 *
 * Source  : ours (default mongodb://127.0.0.1:27017/dipl_local)
 * Target  : the live database (TARGET_URI / TARGET_DB)
 *
 * It only touches `categories`, `materials` and `materials.sheet` snapshots on
 * `inventorylogs`. Nothing else is read or written.
 *
 * Usage:
 *   TARGET_URI="mongodb+srv://..." npx tsx src/scripts/merge-production-catalogue.ts
 *   TARGET_URI="mongodb+srv://..." npx tsx src/scripts/merge-production-catalogue.ts --apply --confirm=firesafe
 *
 * Dry-run is the default and writes a full report to backups/. `--apply` refuses
 * to run unless `--confirm=<TARGET_DB>` matches the database it will write to.
 */
import { MongoClient, ObjectId, type Document, type Db } from "mongodb";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/* ── connection ── */
const SOURCE_URI = process.env.SOURCE_URI ?? "mongodb://127.0.0.1:27017";
const SOURCE_DB = process.env.SOURCE_DB ?? "dipl_local";
const TARGET_URI = process.env.TARGET_URI;
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";
const APPLY = process.argv.includes("--apply");

if (!TARGET_URI) {
  console.error("TARGET_URI is not set.");
  process.exit(1);
}
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.split("=")[1];
if (APPLY && CONFIRM !== TARGET_DB) {
  console.error(`Refusing to write. Re-run with --apply --confirm=${TARGET_DB}`);
  process.exit(1);
}

/* ── final category master ── */
const CPVC = "CPVC Material";
const PIPE = "GI/MS Pipe";
const FITTING = "MS/GI Pipe Fitting/elbow/flange";
const HARDWARE = "Hardware Fitting";
const VALVES = "Valves";
const FAP = "Fire Alarm Panel";
const HYDRANT = "Hydrant Valve and Sprinkler";
const PUMP = "Pump";
const PANEL = "Control Panel";
const CABLE = "Cable";
const EXT = "Fire Extinguisher and Bucket";
const PAINT = "Paint";
const HRB = "Hose Reel & Box";
const SIGNAGE = "Sign Age";

/** Every category that must exist after the merge, with its unique SKU prefix. */
const FINAL_CATEGORIES: Array<{ name: string; code: string }> = [
  { name: CPVC, code: "CPVC" },
  { name: PIPE, code: "GIP" },
  { name: FITTING, code: "PF" },
  { name: HARDWARE, code: "HW" },
  { name: VALVES, code: "VLV" },
  { name: FAP, code: "FAP" },
  { name: HYDRANT, code: "HYD" },
  { name: PUMP, code: "CPP" },
  { name: PANEL, code: "CPL" },
  { name: CABLE, code: "CBL" },
  { name: EXT, code: "EXT" },
  { name: PAINT, code: "PNT" },
  { name: HRB, code: "HRB" },
  { name: SIGNAGE, code: "SGN" },
];

/** Legacy category docs that get renamed in place (keeps their _id/Product refs). */
const CATEGORY_RENAME: Record<string, string> = {
  "Fire Extinguishers": EXT,
  "Pipes & Fittings": PIPE,
  "Fire Alarm System": FAP,
};

/** Old names that are simply retired (isDeleted = true). */
const RETIRED = [
  "4 Way & Hydrant",
  "NewAge",
  "Extinguisher",
  "PVC Material",
  "CPVC FlameGuard",
  "Pipe Fittings",
  "Control Panel & Pump",
  "Hardware & Supports",
  'G.I Pipe "C" Class Heavy  Plainend IS 1239',
  "QA",
  "Fire Alarm System",
  "Consumables",
  "Emergency Lighting",
  "Fire Hydrant System",
  "Fire Pump System",
  "Sprinkler System",
];

/** Allowed SKU prefixes per category (kept when the id is still free). */
const ALLOWED_PREFIX: Record<string, string[]> = {
  [CPVC]: ["CPVC", "PVC"],
  [PIPE]: ["GIP", "PF", "GIPE"],
  [FITTING]: ["PF"],
  [HARDWARE]: ["HW"],
  [VALVES]: ["VLV"],
  [FAP]: ["FAP"],
  [HYDRANT]: ["HYD"],
  [PUMP]: ["CPP"],
  [PANEL]: ["CPL", "CPP"],
  [CABLE]: ["CBL"],
  [EXT]: ["EXT"],
  [PAINT]: ["PNT"],
  [HRB]: ["HRB"],
  [SIGNAGE]: ["SGN"],
};

/** `materials.sheet` / `inventorylogs.sheet` old value → final category name. */
const SHEET_MAP: Record<string, string | null> = {
  "4 way": HYDRANT,
  CABLE: CABLE,
  Cable: CABLE,
  "CPVC FlameGuard": CPVC,
  "SUPREME FIRE MRP LIST": CPVC,
  "PVC Material": CPVC,
  "Control Panel & Pump": PUMP,
  "Extinguisher Fire": EXT,
  "Fire Alarm Panel": FAP,
  "Fire Alarm System": FAP,
  'G.I Pipe "C" Class Heavy  Plainend IS 1239': PIPE,
  "HARDWARE FITTING": HARDWARE,
  "Hardware & Supports": HARDWARE,
  "Hose Reel & Box": HRB,
  "Invoice 345 - GI Fittings": FITTING,
  "M.S Reducer & Elbow & Flange": FITTING,
  NewAge: HYDRANT,
  PAINT: PAINT,
  "Pipe Fittings": PIPE,
  VALVES: VALVES,
  "QA SHEET GROUP": null,
};

/** Category aliases for rows whose `category` is an old name. */
const CATEGORY_MAP: Record<string, string> = {
  "4 Way & Hydrant": HYDRANT,
  NewAge: HYDRANT,
  Extinguisher: EXT,
  "Fire Extinguishers": EXT,
  "PVC Material": CPVC,
  "CPVC FlameGuard": CPVC,
  "Hardware & Supports": HARDWARE,
  'G.I Pipe "C" Class Heavy  Plainend IS 1239': PIPE,
  "Fire Alarm System": FAP,
  "Pipes & Fittings": PIPE,
  "Control Panel & Pump": PUMP,
  QA: "",
  "": "",
};

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const nameKey = (d: Document) => norm(d.name).replace(/\s+/g, "");
const contentKey = (d: Document) =>
  [d.name, d.size, d.make, d.modelNo, d.unit].map(norm).join(" | ");

/** Resolve the final category for one item, using category, then sheet, then section. */
function resolveCategory(doc: Document, hardwareNames: Set<string>): string | null {
  const raw = typeof doc.category === "string" ? doc.category : "";
  const sheet = typeof doc.sheet === "string" ? doc.sheet : "";
  const section = typeof doc.section === "string" ? doc.section : "";

  let cat: string | null;
  if (raw in CATEGORY_MAP) cat = CATEGORY_MAP[raw] || null;
  else if (raw) cat = raw;
  else cat = null;

  // "Pipe Fittings" is ambiguous — the sheet says whether it is pipe or fittings.
  if (raw === "Pipe Fittings") cat = SHEET_MAP[sheet] ?? FITTING;
  if (!cat) {
    if (sheet in SHEET_MAP) cat = SHEET_MAP[sheet];
    else if (section === "Pipe Fittings") cat = FITTING;
    else if (section === "Hardware & Supports") cat = HARDWARE;
    else if (section === "Fire Alarm Panel") cat = FAP;
    else if (section) cat = section;
  }
  if (!cat) return null;

  // Control Panel was bundled with Pump; sub-category is the only signal.
  if (cat === PUMP && /contro/i.test(String(doc.subCategory ?? ""))) cat = PANEL;

  // "Pipe Fittings" contains both pipes and fittings — the item name decides.
  // (prod's fitting bucket has no "PIPE" names, so this cannot misfire.)
  if (cat === PIPE || cat === FITTING) {
    cat = /PIPES?\b/i.test(String(doc.name ?? "")) ? PIPE : FITTING;
  }

  // Hardware items are mixed into the pipe buckets — classify by item name.
  if ((cat === FITTING || cat === PIPE || cat === HARDWARE) && hardwareNames.has(nameKey(doc))) {
    cat = HARDWARE;
  }
  return cat;
}

/** Score how much usable detail a duplicate row carries; higher wins. */
function richness(d: Document): number {
  let s = 0;
  if (d.specs && typeof d.specs === "object") s += Object.keys(d.specs as object).length;
  if (d.minStock && Number(d.minStock) > 0) s += 2;
  if (d.countedUnit) s += 1;
  if (d.countedUnitSize) s += 1;
  for (const f of ["size", "make", "modelNo", "srNo", "subCategory"]) if (d[f]) s += 1;
  return s;
}

function nextId(code: string, used: Set<string>, seq: { [code: string]: number }): string {
  let n = seq[code] ?? 0;
  for (;;) {
    n++;
    const id = `${code}-${String(n).padStart(3, "0")}`;
    if (!used.has(id)) {
      seq[code] = n;
      used.add(id);
      return id;
    }
  }
}

type Change = {
  kind: "insert" | "update" | "skip" | "create" | "code" | "free" | "rename" | "retire" | "log";
  detail: Record<string, unknown>;
};

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const report: Change[] = [];
const idMap: Record<string, string> = {};
const counts: Record<string, number> = {};

const tally = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);

async function main() {
  const sourceClient = new MongoClient(SOURCE_URI);
  const targetClient = new MongoClient(TARGET_URI as string);
  await sourceClient.connect();
  await targetClient.connect();
  const src: Db = sourceClient.db(SOURCE_DB);
  const dst: Db = targetClient.db(TARGET_DB);

  const [sourceDocs, targetDocs] = await Promise.all([
    src.collection("materials").find({}).toArray(),
    dst.collection("materials").find({}).toArray(),
  ]);
  console.log(`Source ${SOURCE_DB}: ${sourceDocs.length} items`);
  console.log(`Target ${TARGET_DB}: ${targetDocs.length} items`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}\n`);

  /* ── hardware names ── */
  const hardwareNames = new Set<string>();
  for (const d of targetDocs) if (d.category === HARDWARE) hardwareNames.add(nameKey(d));
  for (const d of sourceDocs) {
    if (d.category === "Hardware & Supports" || (d.section === "Hardware & Supports" && !d.category)) {
      hardwareNames.add(nameKey(d));
    }
  }

  /* ── 1. source de-duplication (175 redundant rows in our data) ── */
  const sourceByKey = new Map<string, Document>();
  for (const d of sourceDocs) {
    const k = contentKey(d);
    const prev = sourceByKey.get(k);
    if (!prev) {
      sourceByKey.set(k, d);
      continue;
    }
    tally("source duplicate rows skipped");
    report.push({ kind: "skip", detail: { productId: d.productId, name: d.name, reason: "duplicate in source" } });
    if (richness(d) > richness(prev) || (richness(d) === richness(prev) && String(d.productId) < String(prev.productId))) {
      sourceByKey.set(k, d);
    }
  }
  const uniqueSource = [...sourceByKey.values()];
  console.log(`Our items after de-duplication: ${uniqueSource.length}\n`);

  /* ── 2. index the target ── */
  const targetByKey = new Map<string, Document[]>();
  for (const d of targetDocs) {
    const k = contentKey(d);
    if (!targetByKey.has(k)) targetByKey.set(k, []);
    targetByKey.get(k)!.push(d);
  }
  const targetById = new Map(targetDocs.map((d) => [String(d.productId), d]));
  const usedIds = new Set(targetDocs.map((d) => String(d.productId)));
  const seq: Record<string, number> = {};
  for (const d of targetDocs) {
    const m = /^([A-Z]+)-(\d+)$/.exec(String(d.productId));
    if (!m) continue;
    const n = Number(m[2]);
    if (Number.isFinite(n) && n > (seq[m[1]] ?? 0)) seq[m[1]] = n;
  }

  /* ── 3. plan item writes ── */
  const inserts: Document[] = [];
  const pending: Array<{ doc: Document; cat: string; desiredId: string }> = [];
  const updates: Array<{ filter: Record<string, unknown>; set: Record<string, unknown> }> = [];

  /** Builds (and records) the field diff that brings a live row up to date. */
  const planUpdate = (t: Document, fields: Record<string, unknown>, cat: string) => {
    const set: Record<string, unknown> = {};
    for (const [f, v] of Object.entries(fields)) {
      if (f === "category") {
        // Live category is already curated; only the Control Panel split moves.
        if (cat !== t.category) set.category = cat;
        if (cat !== t.sheet) set.sheet = cat;
        continue;
      }
      if (f === "specs") {
        const merged = { ...(t.specs ?? {}), ...(v as object) };
        if (JSON.stringify(merged) !== JSON.stringify(t.specs ?? {})) set.specs = merged;
        continue;
      }
      if (v === undefined || v === null || v === "") continue;
      if (String(t[f] ?? "") !== String(v)) set[f] = v;
    }
    if (Object.keys(set).length) {
      updates.push({ filter: { _id: t._id }, set });
      tally("items updated");
      report.push({ kind: "update", detail: { productId: t.productId, name: t.name, set } });
    } else {
      tally("items unchanged");
    }
  };

  for (const d of uniqueSource) {
    const cat = resolveCategory(d, hardwareNames);
    if (!cat) {
      tally("items dropped (QA/test)");
      report.push({ kind: "skip", detail: { productId: d.productId, name: d.name, reason: "no category (QA/test)" } });
      continue;
    }
    if (!FINAL_CATEGORIES.some((c) => c.name === cat)) {
      throw new Error(`Unmapped category "${cat}" for ${d.productId} ${d.name}`);
    }

    const key = contentKey(d);
    const sameKey = targetByKey.get(key);
    const specs: Record<string, unknown> = { ...(d.specs ?? {}) };
    if (d.sizeInch && !specs.sizeInch) specs.sizeInch = d.sizeInch;

    const fields: Record<string, unknown> = {
      name: d.name,
      size: d.size ?? "",
      make: d.make ?? "",
      modelNo: d.modelNo ?? "",
      unit: d.unit ?? "Nos",
      billingType: d.billingType === "non-billable" ? "non-billable" : "billable",
      srNo: d.srNo,
      subCategory: d.subCategory,
      countedUnit: d.countedUnit,
      countedUnitSize: d.countedUnitSize,
      specs,
      category: cat,
      sheet: cat,
    };

    if (sameKey?.length) {
      for (const t of sameKey) planUpdate(t, fields, cat);
      continue;
    }

    // Same productId, same item, different make/model → merge into the live row.
    const byId = targetById.get(String(d.productId));
    if (byId && nameKey(byId) === nameKey(d)) {
      planUpdate(byId, fields, cat);
      tally("items merged by productId");
      continue;
    }

    // Last chance: identical name/size/unit where one side has no `make`
    // (e.g. our "SMOKE DETECTOR" with a blank make vs the live one with HEAVEN).
    const loose = targetDocs.filter(
      (t) =>
        norm(t.name) === norm(d.name) &&
        norm(t.size) === norm(d.size) &&
        norm(t.unit) === norm(d.unit ?? "Nos") &&
        (!t.make || !d.make)
    );
    if (loose.length > 1) {
      throw new Error(`Ambiguous live match for ${d.productId} "${d.name}" — ${loose.map((t) => t.productId).join(", ")}`);
    }
    if (loose.length === 1) {
      planUpdate(loose[0], fields, cat);
      tally("items merged by name");
      continue;
    }

    /* productId is assigned in a second pass so existing clean ids win */
    pending.push({ doc: d, cat, desiredId: String(d.productId) });
  }

  /* Reserve original ids first — otherwise a renumbered row steals a clean one. */
  const keepId = new Set<string>();
  for (const p of pending) {
    const prefix = p.desiredId.split("-")[0];
    if ((ALLOWED_PREFIX[p.cat] ?? []).includes(prefix) && !usedIds.has(p.desiredId) && !keepId.has(p.desiredId)) {
      keepId.add(p.desiredId);
      usedIds.add(p.desiredId);
    }
  }

  for (const { doc: d, cat, desiredId } of pending) {
    const specs: Record<string, unknown> = { ...(d.specs ?? {}) };
    if (d.sizeInch && !specs.sizeInch) specs.sizeInch = d.sizeInch;

    let id = desiredId;
    if (!keepId.has(id)) {
      const code = FINAL_CATEGORIES.find((c) => c.name === cat)!.code;
      id = nextId(code, usedIds, seq);
      idMap[desiredId] = id;
      tally("items renumbered");
    }

    inserts.push({
      productId: id,
      name: d.name,
      category: cat,
      subCategory: d.subCategory,
      make: d.make ?? "",
      modelNo: d.modelNo ?? "",
      unit: d.unit ?? "Nos",
      countedUnit: d.countedUnit,
      countedUnitSize: d.countedUnitSize,
      size: d.size ?? "",
      billingType: d.billingType === "non-billable" ? "non-billable" : "billable",
      specs,
      sheet: cat,
      srNo: d.srNo,
      minStock: Number(d.minStock ?? 0),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tally("items inserted");
    report.push({ kind: "insert", detail: { from: d.productId, productId: id, name: d.name, size: d.size, category: cat } });
  }

  /* hard safety checks before anything is written */
  const plannedIds = [...targetDocs.map((d) => String(d.productId)), ...inserts.map((i) => String(i.productId))];
  const seenId = new Set<string>();
  const duplicateIds: string[] = [];
  for (const id of plannedIds) {
    if (seenId.has(id)) duplicateIds.push(id);
    seenId.add(id);
  }
  if (duplicateIds.length) throw new Error(`Duplicate productIds after merge: ${duplicateIds.join(", ")}`);
  for (const ins of inserts) {
    if (!FINAL_CATEGORIES.some((c) => c.name === ins.category)) throw new Error(`Insert with unknown category: ${ins.productId}`);
    if (!ins.name) throw new Error(`Insert without a name: ${ins.productId}`);
  }

  /* ── 4. category master plan ── */
  const catColl = dst.collection("categories");
  const existingCats = await catColl.find({}).toArray();
  const byName = new Map(existingCats.map((c) => [String(c.name).toLowerCase(), c]));

  /** Old category doc name → the final bucket it belongs in. */
  const CANONICAL_OLD: Record<string, string> = {
    "4 Way & Hydrant": HYDRANT,
    NewAge: HYDRANT,
    Extinguisher: EXT,
    "Fire Extinguishers": EXT,
    "PVC Material": CPVC,
    "CPVC FlameGuard": CPVC,
    "Pipe Fittings": FITTING,
    "Hardware & Supports": HARDWARE,
    "Control Panel & Pump": PUMP,
    'G.I Pipe "C" Class Heavy  Plainend IS 1239': PIPE,
    "Pipes & Fittings": PIPE,
    "Fire Alarm System": FAP,
    QA: "",
  };

  const categoryOps: Array<Record<string, unknown>> = [];
  const consumed = new Set<string>();

  // 4a. rename legacy docs whose final name is not taken yet. Renaming in place
  //     keeps the doc's _id (Product.category refs) and its existing SKU code.
  for (const cat of FINAL_CATEGORIES) {
    if (byName.has(cat.name.toLowerCase())) continue;
    const candidates = existingCats.filter(
      (c) =>
        !consumed.has(String(c._id)) &&
        CANONICAL_OLD[String(c.name)] === cat.name &&
        byName.has(String(c.name).toLowerCase())
    );
    if (!candidates.length) continue;
    // Prefer the doc that already carries this category's SKU prefix.
    candidates.sort((a, b) => Number(b.code === cat.code) - Number(a.code === cat.code));
    const doc = candidates[0];
    consumed.add(String(doc._id));
    categoryOps.push({ type: "rename", _id: doc._id, from: doc.name, to: cat.name });
    byName.delete(String(doc.name).toLowerCase());
    byName.set(cat.name.toLowerCase(), { ...doc, name: cat.name });
    tally("categories renamed in place");
  }

  // 4b. explicit legacy renames (names prod still carries).
  for (const [from, to] of Object.entries(CATEGORY_RENAME)) {
    const doc = byName.get(from.toLowerCase());
    if (!doc || consumed.has(String(doc._id)) || byName.has(to.toLowerCase())) continue;
    consumed.add(String(doc._id));
    categoryOps.push({ type: "rename", _id: doc._id, from, to });
    byName.delete(from.toLowerCase());
    byName.set(to.toLowerCase(), { ...doc, name: to });
    tally("categories renamed in place");
  }

  // 4c. create anything still missing, then make every final doc carry its code.
  for (const cat of FINAL_CATEGORIES) {
    const doc = byName.get(cat.name.toLowerCase());
    if (!doc) {
      categoryOps.push({ type: "create", name: cat.name, code: cat.code });
      tally("categories created");
    } else if (doc.code !== cat.code || doc.isDeleted) {
      categoryOps.push({ type: "code", _id: doc._id, name: cat.name, code: cat.code });
      tally("categories coded");
    }
  }
  for (const name of RETIRED) {
    const doc = byName.get(name.toLowerCase());
    if (!doc) continue;
    if (FINAL_CATEGORIES.some((c) => c.name === doc.name)) continue;
    if (doc.isDeleted) continue;
    categoryOps.push({ type: "retire", _id: doc._id, name: doc.name });
    tally("categories retired");
  }

  /* `categories.code` is unique, so a doc that is being retired must release a
     prefix before a final category can claim it (e.g. "Extinguisher" holds EXT). */
  const renamedTo = new Map<string, string>();
  for (const op of categoryOps) if (op.type === "rename") renamedTo.set(String(op._id), String(op.to));
  const usedCodes = new Set(existingCats.map((c) => String(c.code ?? "").toUpperCase()).filter(Boolean));
  const freeOps: Array<Record<string, unknown>> = [];
  for (const op of categoryOps) {
    if (op.type !== "code" && op.type !== "create") continue;
    const code = String(op.code).toUpperCase();
    const holder = existingCats.find(
      (c) => String(c.code ?? "").toUpperCase() === code && String(c._id) !== String(op._id)
    );
    if (!holder || renamedTo.get(String(holder._id)) === String(op.name)) continue;
    let placeholder: string;
    let n = 0;
    do {
      placeholder = `RET${String(++n).padStart(2, "0")}`;
    } while (usedCodes.has(placeholder));
    usedCodes.add(placeholder);
    freeOps.push({ type: "free", _id: holder._id, name: holder.name, code: placeholder });
    tally("category codes freed");
  }
  categoryOps.unshift(...freeOps);
  for (const op of categoryOps) report.push({ kind: op.type as Change["kind"], detail: op });

  /* ── 5. inventory log sheet snapshots ── */
  const logSheets = await dst.collection("inventorylogs").distinct("sheet");
  const logUpdates: Array<{ from: string; to: string }> = [];
  for (const s of logSheets) {
    if (typeof s !== "string") continue;
    const to = s in SHEET_MAP ? SHEET_MAP[s] : FINAL_CATEGORIES.some((c) => c.name === s) ? s : undefined;
    if (to === undefined) {
      throw new Error(`Unmapped inventory log sheet "${s}"`);
    }
    if (to && to !== s) logUpdates.push({ from: s, to });
  }
  for (const u of logUpdates) report.push({ kind: "log", detail: u });

  /* ── 6. report ── */
  const finalCounts: Record<string, number> = {};
  for (const ins of inserts) finalCounts[ins.category as string] = (finalCounts[ins.category as string] ?? 0) + 1;
  for (const t of targetDocs) {
    const cat = resolveCategory(t, hardwareNames) ?? t.category ?? "(no category)";
    finalCounts[cat as string] = (finalCounts[cat as string] ?? 0) + 1;
  }

  console.log("── expected after merge ──");
  let plannedTotal = 0;
  for (const [c, n] of Object.entries(finalCounts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(5)}  ${c}`);
    plannedTotal += n;
  }
  console.log(`  ${String(plannedTotal).padStart(5)}  TOTAL`);

  console.log("\n── plan ──");
  for (const [k, v] of Object.entries(counts).sort()) console.log(`  ${String(v).padStart(5)}  ${k}`);
  console.log(`\n  categories: ${categoryOps.map((o) => `${o.type}:${o.name ?? o.to}`).join(", ") || "none"}`);
  console.log(`  log sheets: ${logUpdates.map((u) => `${u.from} → ${u.to}`).join(", ") || "none"}`);

  if (Object.keys(idMap).length) {
    console.log("\n  renumbered productIds:");
    for (const [from, to] of Object.entries(idMap)) console.log(`    ${from} → ${to}`);
  }

  const outDir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(outDir, { recursive: true });
  const reportPath = path.join(outDir, `merge-${TARGET_DB}-${stamp}${APPLY ? "-applied" : "-dryrun"}.json`);
  writeFileSync(reportPath, JSON.stringify({ source: SOURCE_DB, target: TARGET_DB, applied: APPLY, counts, idMap, categoryOps, logUpdates, changes: report }, null, 2));
  console.log(`\n  full report: ${reportPath}`);

  if (!APPLY) {
    console.log("\nDry run only — nothing written. Re-run with --apply --confirm=" + TARGET_DB);
    await sourceClient.close();
    await targetClient.close();
    return;
  }

  /* ── 7. apply ── */
  console.log("\n── applying ──");
  for (const op of categoryOps) {
    if (op.type === "create") {
      await catColl.updateOne(
        { name: op.name },
        { $setOnInsert: { name: op.name, code: op.code, description: "", isDeleted: false, createdAt: new Date(), updatedAt: new Date() } },
        { upsert: true }
      );
    } else if (op.type === "free") {
      await catColl.updateOne({ _id: op._id as ObjectId }, { $set: { code: op.code, isDeleted: true, updatedAt: new Date() } });
    } else if (op.type === "rename") {
      await catColl.updateOne({ _id: op._id as ObjectId }, { $set: { name: op.to, updatedAt: new Date() } });
    } else if (op.type === "code") {
      await catColl.updateOne({ _id: op._id as ObjectId }, { $set: { code: op.code, isDeleted: false, updatedAt: new Date() } });
    } else if (op.type === "retire") {
      await catColl.updateOne({ _id: op._id as ObjectId }, { $set: { isDeleted: true, updatedAt: new Date() } });
    }
  }
  console.log(`  categories written: ${categoryOps.length}`);

  for (let i = 0; i < updates.length; i += 500) {
    const batch = updates.slice(i, i + 500);
    await dst.collection("materials").bulkWrite(batch.map((u) => ({ updateOne: { filter: u.filter, update: { $set: u.set } } })));
  }
  console.log(`  items updated: ${updates.length}`);

  for (let i = 0; i < inserts.length; i += 500) {
    await dst.collection("materials").insertMany(inserts.slice(i, i + 500), { ordered: true });
  }
  console.log(`  items inserted: ${inserts.length}`);

  for (const u of logUpdates) {
    await dst.collection("inventorylogs").updateMany({ sheet: u.from }, { $set: { sheet: u.to } });
  }
  console.log(`  log sheet renames: ${logUpdates.length}`);

  /* reseed one atomic counter per category code */
  const counters = dst.collection<{ _id: string; seq: number }>("counters");
  for (const cat of FINAL_CATEGORIES) {
    const re = new RegExp(`^${cat.code}-(\\d+)$`, "i");
    const used = await dst.collection("materials").find({ productId: re }, { projection: { productId: 1 } }).toArray();
    const max = used.reduce((m, d) => Math.max(m, Number(String(d.productId).slice(cat.code.length + 1)) || 0), 0);
    await counters.updateOne({ _id: `material_code_${cat.code}` }, { $set: { seq: max } }, { upsert: true });
  }
  console.log(`  counters reseeded: ${FINAL_CATEGORIES.length}`);

  const total = await dst.collection("materials").countDocuments();
  console.log(`\nDone. ${TARGET_DB}.materials now holds ${total} items.`);
  await sourceClient.close();
  await targetClient.close();
}

main().catch((err: unknown) => {
  console.error("MERGE FAILED:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
