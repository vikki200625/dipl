/**
 * One-off merge: copy every non-Dream-Home operational record from the local
 * `dipl_local` database into the live database (default `firesafe`).
 *
 * Scope: projects, purchase orders, challans, GRNs, project site logs, stock
 * lots and inventory logs. Master data (customers/vendors/employees) is never
 * modified — only the handful of records referenced by the imported documents
 * are inserted when they are missing on live, keeping their original `_id` so
 * every reference stays valid without rewriting it.
 *
 * Dream Home is excluded by project id: none of its POs, challans, GRNs, site
 * logs, BOQ lines or shortages are copied.
 *
 * Dry-run by default. Write with:
 *   TARGET_URI='mongodb+srv://…/firesafe' TARGET_DB=firesafe \
 *     npx tsx src/scripts/merge-local-operations.ts --apply --confirm=firesafe
 *
 * --include-dream-home also copies the Dream Home project and its documents,
 * mapping the local DH project onto the live DH project (matched by name —
 * the live copy has projectId=null). DH POs/challans whose business number
 * already exists live as a DIFFERENT document are renumbered to the next
 * free number instead of overwriting the live document.
 */
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient, ObjectId, type Db, type Document } from "mongodb";

const APPLY = process.argv.includes("--apply");
const INCLUDE_DH = process.argv.includes("--include-dream-home");
const CONFIRM = process.argv.find((a) => a.startsWith("--confirm="))?.slice("--confirm=".length) ?? "";
const SOURCE_URI = process.env.SOURCE_URI ?? "mongodb://127.0.0.1:27017";
const SOURCE_DB = process.env.SOURCE_DB ?? "dipl_local";
const TARGET_URI = process.env.TARGET_URI ?? "";
const TARGET_DB = process.env.TARGET_DB ?? "firesafe";

const DREAM_HOME = "6b0015bf07764947b701613a";

if (!TARGET_URI) throw new Error("TARGET_URI is required");
if (APPLY && CONFIRM !== TARGET_DB) throw new Error(`Refusing to write: pass --confirm=${TARGET_DB}`);

const norm = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const contentKey = (d: Document) => [d.name, d.size, d.make, d.modelNo, d.unit].map(norm).join(" | ");
const keyOf = (d: Document, withCategory: boolean) =>
  withCategory ? `${contentKey(d)} || ${norm(d.category)}` : contentKey(d);
const looseKey = (d: Document) =>
  [norm(d.name), norm(d.size), norm(d.unit ?? "Nos"), norm(d.category)].join("|");
const isQa = (productId: unknown) => /^QA/i.test(String(productId ?? ""));
const byId = (a: Document, b: Document) => String(a.productId).localeCompare(String(b.productId));

const counts = new Map<string, number>();
const tally = (label: string, n = 1) => counts.set(label, (counts.get(label) ?? 0) + n);
const report: Array<{ kind: string; detail: unknown }> = [];
const warnings: string[] = [];

type Plan = Record<string, Document[]>;

async function load(db: Db, name: string): Promise<Document[]> {
  return db.collection(name).find({}).toArray();
}

function stripId(doc: Document) {
  const rest = { ...doc };
  delete rest._id;
  return rest;
}

function pushPlan(plans: Plan, collection: string, doc: Document) {
  (plans[collection] ??= []).push(doc);
}

async function main() {
  const client = new MongoClient(TARGET_URI);
  await client.connect();
  const dst = client.db(TARGET_DB);
  const srcClient = new MongoClient(SOURCE_URI);
  await srcClient.connect();
  const src = srcClient.db(SOURCE_DB);

  console.log(`Source ${SOURCE_DB} → Target ${TARGET_DB}`);
  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"}\n`);

  const [
    srcMaterials, dstMaterials, dstCategories,
    srcProjects, srcPos, srcChallans, srcGrns, srcSiteLogs, srcLots, srcLogs,
    srcUsers, srcVendors, srcCustomers, srcEmployees, srcCounters,
    dstUsers, dstVendors, dstCustomers, dstEmployees, dstCounters,
  ] = await Promise.all([
    load(src, "materials"), load(dst, "materials"), load(dst, "categories"),
    load(src, "projects"), load(src, "primaryorders"), load(src, "challans"),
    load(src, "grns"), load(src, "projectsitelogs"), load(src, "stocklots"),
    load(src, "inventorylogs"), load(src, "users"), load(src, "vendors"),
    load(src, "customers"), load(src, "employees"), load(src, "counters"),
    load(dst, "users"), load(dst, "vendors"), load(dst, "customers"),
    load(dst, "employees"), load(dst, "counters"),
  ]);

  /* ── material resolution: local material → live material ──
     Exact productId first, then content key (name/size/make/model/unit) plus
     the final category, then a loose name/size/unit match. Duplicated live
     rows are disambiguated by the category's SKU prefix. */
  const catCode = new Map(dstCategories.map((c) => [norm(c.name), String(c.code ?? "").toUpperCase()]));
  const dstByPid = new Map(dstMaterials.map((m) => [String(m.productId), m]));
  const dstByKey = new Map<string, Document[]>();
  for (const m of dstMaterials) {
    const k = keyOf(m, true);
    (dstByKey.get(k) ?? dstByKey.set(k, []).get(k)!).push(m);
  }
  const dstByLoose = new Map<string, Document[]>();
  const dstByContent = new Map<string, Document[]>();
  const dstByLooseNoCat = new Map<string, Document[]>();
  const looseNoCatKey = (d: Document) => [norm(d.name), norm(d.size), norm(d.unit ?? "Nos")].join("|");
  for (const m of dstMaterials) {
    const k = looseKey(m);
    (dstByLoose.get(k) ?? dstByLoose.set(k, []).get(k)!).push(m);
    const ck = keyOf(m, false);
    (dstByContent.get(ck) ?? dstByContent.set(ck, []).get(ck)!).push(m);
    const lk = looseNoCatKey(m);
    (dstByLooseNoCat.get(lk) ?? dstByLooseNoCat.set(lk, []).get(lk)!).push(m);
  }

  /* Resolution order: exact content (with, then without, category) first.
     productId alone is NOT trusted first: the catalogue merge renumbers
     colliding local items (e.g. local CPVC-001 is a different item from live
     CPVC-001), so a productId-first match can silently pick the wrong item. */
  const matMap = new Map<string, { dst: Document | null; excluded: boolean }>();
  for (const m of srcMaterials) {
    const pick = (cands: Document[]): Document | null => {
      if (!cands.length) return null;
      if (cands.length === 1) return cands[0];
      const byPid = cands.find((x) => String(x.productId) === String(m.productId));
      if (byPid) return byPid;
      const code = catCode.get(norm(m.category)) ?? "";
      const chosen =
        (code ? cands.find((x) => String(x.productId).startsWith(`${code}-`)) : undefined) ??
        [...cands].sort(byId)[0];
      warnings.push(`Ambiguous live match for ${m.productId}; chose ${chosen.productId}`);
      return chosen;
    };
    let hit: Document | null = null;
    let how = "";
    hit = pick(dstByKey.get(keyOf(m, true)) ?? []);
    if (hit) how = "content+category";
    if (!hit) {
      hit = pick(dstByContent.get(keyOf(m, false)) ?? []);
      if (hit) how = "content";
    }
    if (!hit) {
      const byPid = dstByPid.get(String(m.productId));
      if (byPid && norm(byPid.name).replace(/\s+/g, "") === norm(m.name).replace(/\s+/g, "")) {
        hit = byPid;
        how = "productId+name";
      }
    }
    if (!hit) {
      hit = pick(dstByLoose.get(looseKey(m)) ?? []);
      if (hit) how = "loose+category";
    }
    if (!hit) {
      hit = pick(dstByLooseNoCat.get(looseNoCatKey(m)) ?? []);
      if (hit) how = "loose";
    }
    if (!hit) {
      hit = dstByPid.get(String(m.productId)) ?? null;
      if (hit) {
        how = "productId-only FALLBACK";
        warnings.push(`ProductId-only fallback for ${m.productId} "${m.name}" -> live "${hit.name}" (${hit.productId})`);
      }
    }
    if (hit) tally(`material resolved: ${how}`);
    matMap.set(String(m._id), { dst: hit, excluded: !hit && isQa(m.productId) });
    if (!hit && !isQa(m.productId)) throw new Error(`No live match for material ${m.productId} "${m.name}"`);
  }

  const resolveMaterial = (ref: unknown, productId: unknown) => {
    const found = matMap.get(String(ref));
    if (found) return found;
    if (isQa(productId)) return { dst: null, excluded: true };
    throw new Error(`Unresolved material reference ${String(ref)} (${String(productId)})`);
  };

  /* ── users: same person by email ── */
  const dstUserByEmail = new Map(dstUsers.filter((u) => u.email).map((u) => [norm(u.email), u]));
  const userMap = new Map(srcUsers.map((u) => [String(u._id), dstUserByEmail.get(norm(u.email))?._id ?? null]));
  const mapUser = (ref: unknown) => (ref ? userMap.get(String(ref)) ?? null : null);

  /* ── master data referenced by the imported documents ──
     Never update an existing live row. A missing one is inserted with its
     original _id so the documents keep pointing at it. */
  const liveCustomer = (c: Document) =>
    dstCustomers.find((d) => norm(d.companyName) === norm(c.companyName)) ??
    (c.gst ? dstCustomers.find((d) => norm(d.gst) === norm(c.gst)) : undefined);
  const liveVendor = (v: Document) =>
    dstVendors.find((d) => norm(d.vendorName) === norm(v.vendorName)) ??
    (v.gst ? dstVendors.find((d) => norm(d.gst) === norm(v.gst)) : undefined);
  const liveEmployee = (e: Document) => dstEmployees.find((d) => norm(d.name) === norm(e.name));

  const notDh = (projectRef: unknown) => INCLUDE_DH || String(projectRef ?? "") !== DREAM_HOME;
  const projects = srcProjects.filter((p) => INCLUDE_DH || String(p._id) !== DREAM_HOME);
  const pos = srcPos.filter((d) => notDh(d.project));
  const challans = srcChallans.filter((d) => notDh(d.project));
  const grns = srcGrns.filter((d) => notDh(d.project));
  const siteLogs = srcSiteLogs.filter((d) => notDh(d.project));
  const lots = srcLots.filter((l) => !resolveMaterial(l.material, l.productId).excluded);
  const logs = srcLogs.filter((l) => !resolveMaterial(l.material, l.productId).excluded);

  const customerMap = new Map<string, Document>();
  for (const p of projects) {
    if (!p.customer) continue;
    const local = srcCustomers.find((c) => String(c._id) === String(p.customer));
    if (!local) continue;
    const hit = liveCustomer(local);
    customerMap.set(String(local._id), hit ?? { ...local, createdBy: mapUser(local.createdBy) });
    if (!hit) tally("customers inserted (missing live)");
  }
  const vendorMap = new Map<string, Document>();
  const vendorRefs = new Set<string>();
  for (const d of [...pos, ...siteLogs, ...lots]) if (d.vendor) vendorRefs.add(String(d.vendor));
  for (const id of vendorRefs) {
    const local = srcVendors.find((v) => String(v._id) === id);
    if (!local) continue;
    const hit = liveVendor(local);
    vendorMap.set(id, hit ?? { ...local, createdBy: mapUser(local.createdBy) });
    if (!hit) tally("vendors inserted (missing live)");
  }
  const employeeMap = new Map<string, Document>();
  const employeeRefs = new Set<string>();
  for (const p of projects) {
    for (const f of ["projectManager", "projectEngineer"]) if (p[f]) employeeRefs.add(String(p[f]));
    for (const id of p.assignedTeam ?? []) employeeRefs.add(String(id));
  }
  for (const id of employeeRefs) {
    const local = srcEmployees.find((e) => String(e._id) === id);
    if (!local) continue;
    const hit = liveEmployee(local);
    employeeMap.set(id, hit ?? { ...local, createdBy: mapUser(local.createdBy) });
    if (!hit) tally("employees inserted (missing live)");
  }

  /* ── build the write plans ── */
  const plans: Plan = {};
  for (const c of customerMap.values()) if (!liveCustomer(c as Document)) pushPlan(plans, "customers", c);
  for (const v of vendorMap.values()) if (!liveVendor(v as Document)) pushPlan(plans, "vendors", v);
  for (const e of employeeMap.values()) if (!liveEmployee(e as Document)) pushPlan(plans, "employees", e);

  const employeeRef = (ref: unknown) => (ref ? employeeMap.get(String(ref))?._id ?? null : null);

  /* ── natural-key _id remapping ──
     The same project/PO/challan/GRN can exist live under a different _id.
     Upserting by local _id would create a duplicate business document, so a
     planned doc whose natural key already exists live adopts the live _id
     (updated in place), and every reference to the local _id is remapped. */
  const [liveProjects, livePos, liveChallans, liveGrns] = await Promise.all([
    load(dst, "projects"), load(dst, "primaryorders"), load(dst, "challans"), load(dst, "grns"),
  ]);
  const liveProjectByPid = new Map(liveProjects.filter((p) => p.projectId).map((p) => [String(p.projectId), p]));
  const livePoByOrderNo = new Map(livePos.filter((p) => p.orderNo).map((p) => [String(p.orderNo), p]));
  const liveChallanByNo = new Map(liveChallans.map((c) => [String(c.challanNo), c]));
  const liveGrnByNo = new Map(liveGrns.map((g) => [String(g.grnNo), g]));
  const finalProjectId = (localId: unknown) => {
    const lp = srcProjects.find((p) => String(p._id) === String(localId));
    let hit = lp?.projectId ? liveProjectByPid.get(String(lp.projectId)) : undefined;
    if (!hit && lp && String(lp._id) === DREAM_HOME) {
      // Live DH has projectId=null and a shorter name — match by name prefix.
      hit = liveProjects.find((q) => {
        const a = norm(lp.name), b = norm(q.name);
        return a && b && (a.startsWith(b) || b.startsWith(a));
      });
    }
    return hit?._id ?? localId;
  };
  const finalPoId = (localId: unknown) => {
    const lp = srcPos.find((p) => String(p._id) === String(localId));
    const hit = lp?.orderNo ? livePoByOrderNo.get(String(lp.orderNo)) : undefined;
    return hit?._id ?? localId;
  };
  const adoptLiveId = (copy: Document, finalId: unknown, label: string) => {
    if (finalId && String(finalId) !== String(copy._id)) {
      copy._id = finalId;
      tally(label);
    }
  };

  for (const p of projects) {
    const copy: Document = {
      ...p,
      customer: customerMap.get(String(p.customer))?._id ?? null,
      projectManager: employeeRef(p.projectManager),
      projectEngineer: employeeRef(p.projectEngineer),
      assignedTeam: (p.assignedTeam ?? []).map((id: unknown) => employeeRef(id)).filter(Boolean),
      createdBy: mapUser(p.createdBy),
      deletedBy: mapUser(p.deletedBy),
    };
    if (!copy.customer) delete copy.customer;
    for (const f of ["projectManager", "projectEngineer"]) if (!copy[f]) delete copy[f];
    adoptLiveId(copy, finalProjectId(p._id), "projects remapped to live _id");
    pushPlan(plans, "projects", copy);
  }

  /* PO renumbering for orderNo collisions with a different live document
     (e.g. local DH PO-0005 vs the unrelated live PO-0005). */
  const poNum = (n: unknown) => {
    const m = /^PO-(\d+)$/.exec(String(n ?? ""));
    return m ? Number(m[1]) : 0;
  };
  let nextPoNum = Math.max(0, ...livePos.map((p) => poNum(p.orderNo)), ...srcPos.map((p) => poNum(p.orderNo)));
  const poRenumber: Record<string, string> = {};

  for (const p of pos) {
    const copy: Document = {
      ...p,
      vendor: p.vendor ? vendorMap.get(String(p.vendor))?._id ?? null : null,
      lines: (p.lines ?? []).map((l: Document) => {
        const m = resolveMaterial(l.material, l.productId).dst!;
        return { ...l, material: m._id, productId: m.productId };
      }),
      createdBy: mapUser(p.createdBy),
      deliveredBy: mapUser(p.deliveredBy),
    };
    if (!copy.vendor) delete copy.vendor;
    if (copy.project) copy.project = finalProjectId(copy.project);
    delete copy.invoiceId; // vendor invoices are not part of this pass (patched in by push-local-remaining)
    const livePo = p.orderNo ? livePoByOrderNo.get(String(p.orderNo)) : undefined;
    const poCollides = !!livePo && String(livePo._id) !== String(p._id);
    const poSameProject = !!livePo && String(livePo.project ?? "") === String(copy.project ?? "");
    const ownLivePo = livePos.find((x) => String(x._id) === String(p._id));
    if (ownLivePo) {
      copy.orderNo = ownLivePo.orderNo; // already pushed (possibly renumbered): keep its live number
    } else if (poCollides && (String(p.project ?? "") === DREAM_HOME || !poSameProject)) {
      const newNo = `PO-${String(++nextPoNum).padStart(4, "0")}`;
      poRenumber[String(p.orderNo)] = newNo;
      copy.orderNo = newNo;
      warnings.push(`PO renumbered (orderNo collision live): ${p.orderNo} -> ${newNo}`);
      tally("primaryorders renumbered (collision)");
    } else {
      adoptLiveId(copy, finalPoId(p._id), "primaryorders remapped to live _id");
    }
    pushPlan(plans, "primaryorders", copy);
  }

  const challanRenumber: Record<string, string> = { "CH-0004": "CH-0009" };
  const chNum = (n: unknown) => {
    const m = /^CH-(\d+)$/.exec(String(n ?? ""));
    return m ? Number(m[1]) : 0;
  };
  let nextChNum = Math.max(
    0,
    ...liveChallans.map((c) => chNum(c.challanNo)),
    ...srcChallans.map((c) => chNum(c.challanNo)),
    Number(dstCounters.find((c) => String(c._id) === "challan")?.seq ?? 0),
    9,
  );
  const dhChallanRenumber: Record<string, string> = {};
  for (const c of challans) {
    const finalNo = challanRenumber[String(c.challanNo)] ?? c.challanNo;
    const copy: Document = {
      ...c,
      challanNo: finalNo,
      createdBy: mapUser(c.createdBy),
    };
    if (copy.project) copy.project = finalProjectId(copy.project);
    const liveCh = liveChallanByNo.get(String(finalNo));
    const chCollides = !!liveCh && String(liveCh._id) !== String(c._id);
    const chSameProject = !!liveCh && String(liveCh.project ?? "") === String(copy.project ?? "");
    const ownLiveCh = liveChallans.find((x) => String(x._id) === String(c._id));
    if (ownLiveCh) {
      copy.challanNo = ownLiveCh.challanNo; // already pushed (possibly renumbered): keep its live number
    } else if (chCollides && (String(c.project ?? "") === DREAM_HOME || !chSameProject)) {
      const newNo = `CH-${String(++nextChNum).padStart(4, "0")}`;
      dhChallanRenumber[String(c.challanNo)] = newNo;
      copy.challanNo = newNo;
      warnings.push(`Challan renumbered (challanNo collision live): ${c.challanNo} -> ${newNo}`);
      tally("challans renumbered (collision)");
    } else {
      adoptLiveId(copy, liveCh?._id, "challans remapped to live _id");
    }
    pushPlan(plans, "challans", copy);
    if (challanRenumber[String(c.challanNo)]) tally("challans renumbered");
  }

  /* GRN (project, sequence) is unique live: a planned GRN whose sequence is
     already taken under the final project by a different document gets the
     next free sequence for that project. Already-pushed docs keep their
     live sequence so reruns are idempotent. */
  const liveGrnById = new Map(liveGrns.map((g) => [String(g._id), g]));
  const grnSeqOwners = new Map<string, Map<number, string>>();
  const seqOwnersFor = (pid: string) => {
    if (!grnSeqOwners.has(pid)) {
      const m = new Map<number, string>();
      for (const lg of liveGrns) {
        if (String(lg.project ?? "") === pid && lg.sequence != null) m.set(Number(lg.sequence), String(lg._id));
      }
      grnSeqOwners.set(pid, m);
    }
    return grnSeqOwners.get(pid)!;
  };
  for (const g of grns) {
    const copy: Document = { ...g, createdBy: mapUser(g.createdBy) };
    if (copy.project) copy.project = finalProjectId(copy.project);
    adoptLiveId(copy, liveGrnByNo.get(String(g.grnNo))?._id, "grns remapped to live _id");
    const owners = seqOwnersFor(String(copy.project ?? ""));
    const ownLive = liveGrnById.get(String(copy._id));
    if (ownLive && ownLive.sequence != null) {
      copy.sequence = ownLive.sequence;
    } else if (copy.sequence != null && owners.has(Number(copy.sequence))) {
      const nextSeq = Math.max(0, ...owners.keys()) + 1;
      warnings.push(`GRN sequence renumbered (project+sequence collision live): ${g.grnNo} seq ${copy.sequence} -> ${nextSeq}`);
      tally("grns sequence renumbered (collision)");
      copy.sequence = nextSeq;
    }
    if (copy.sequence != null) owners.set(Number(copy.sequence), String(copy._id));
    pushPlan(plans, "grns", copy);
  }

  for (const s of siteLogs) {
    const m = resolveMaterial(s.material, s.productId).dst!;
    const copy: Document = {
      ...s,
      material: m._id,
      productId: m.productId,
      vendor: s.vendor ? vendorMap.get(String(s.vendor))?._id ?? null : null,
      createdBy: mapUser(s.createdBy),
      deliveredBy: mapUser(s.deliveredBy),
    };
    if (!copy.vendor) delete copy.vendor;
    if (copy.project) copy.project = finalProjectId(copy.project);
    delete copy.deliveryReceipt; // delivery receipts are not part of this pass (all local ones are Dream-Home linked)
    pushPlan(plans, "projectsitelogs", copy);
  }

  for (const l of lots) {
    const m = resolveMaterial(l.material, l.productId).dst!;
    const copy: Document = {
      ...l,
      material: m._id,
      productId: m.productId,
      vendor: l.vendor ? vendorMap.get(String(l.vendor))?._id ?? null : null,
    };
    if (!copy.vendor) delete copy.vendor;
    pushPlan(plans, "stocklots", copy);
  }

  /* inventory logs: one row per live material, combining local duplicate rows */
  const dstLogs = await load(dst, "inventorylogs");
  const liveLogByMaterial = new Map(dstLogs.map((l) => [String(l.material), l]));
  const usedLogIds = new Set(dstLogs.map((l) => String(l._id)));
  const logGroups = new Map<string, {
    material: Document; quantity: number; dispatch: number; value: number;
    addedAt: Date; createdAt: Date; updatedAt: Date; notes: Set<string>; sourceId: ObjectId;
  }>();
  for (const l of logs) {
    const m = resolveMaterial(l.material, l.productId).dst!;
    const id = String(m._id);
    const g = logGroups.get(id);
    const added = new Date(l.addedAt ?? l.createdAt ?? Date.now());
    if (!g) {
      logGroups.set(id, {
        material: m,
        quantity: Number(l.quantity ?? 0),
        dispatch: Number(l.quantityToDispatch ?? 0),
        value: Number(l.totalValue ?? 0),
        addedAt: added,
        createdAt: new Date(l.createdAt ?? added),
        updatedAt: new Date(l.updatedAt ?? added),
        notes: new Set(l.note ? [String(l.note)] : []),
        sourceId: l._id,
      });
    } else {
      g.quantity += Number(l.quantity ?? 0);
      g.dispatch += Number(l.quantityToDispatch ?? 0);
      g.value += Number(l.totalValue ?? 0);
      if (added < g.addedAt) g.addedAt = added;
      if (new Date(l.updatedAt ?? added) > g.updatedAt) g.updatedAt = new Date(l.updatedAt ?? added);
      if (l.note) g.notes.add(String(l.note));
    }
  }
  const logUpdates: Array<{ _id: ObjectId; set: Document }> = [];
  const logInserts: Document[] = [];
  for (const g of logGroups.values()) {
    const copy: Document = {
      material: g.material._id,
      productId: g.material.productId,
      sheet: g.material.category,
      quantity: g.quantity,
      quantityToDispatch: g.dispatch,
      purchasePrice: g.quantity > 0 ? Math.round((g.value / g.quantity) * 1e4) / 1e4 : 0,
      totalValue: Math.round(g.value * 100) / 100,
      addedAt: g.addedAt,
      createdAt: g.createdAt,
      updatedAt: g.updatedAt,
    };
    if (g.notes.size) copy.note = [...g.notes].join("; ");
    const live = liveLogByMaterial.get(String(g.material._id));
    if (live) {
      logUpdates.push({ _id: live._id, set: copy });
    } else {
      let id = g.sourceId;
      if (usedLogIds.has(String(id))) id = new ObjectId();
      usedLogIds.add(String(id));
      logInserts.push({ _id: id, ...copy, __v: 0 });
    }
  }

  /* ── preflight: unique keys and _id collisions ── */
  const existing = async (name: string) => load(dst, name);
  const [dstProjects, dstPos, dstChallans, dstGrns] = await Promise.all([
    existing("projects"), existing("primaryorders"), existing("challans"), existing("grns"),
  ]);
  const checkUnique = (label: string, planned: Document[], field: string, liveDocs: Document[]) => {
    const seen = new Map<string, string>();
    for (const d of liveDocs) if (d[field]) seen.set(String(d[field]), `live:${d._id}`);
    const liveById = new Map(liveDocs.map((d) => [String(d._id), d]));
    for (const d of planned) {
      const v = String(d[field] ?? "");
      if (!v) continue;
      // Re-running the script rewrites the same row; that is not a collision.
      if (String(liveById.get(String(d._id))?.[field] ?? "") === v) continue;
      const prev = seen.get(v);
      if (prev) throw new Error(`Duplicate ${label} "${v}" (${prev} vs ${d._id})`);
      seen.set(v, `planned:${d._id}`);
    }
  };
  checkUnique("challan number", plans.challans ?? [], "challanNo", dstChallans);
  checkUnique("GRN number", plans.grns ?? [], "grnNo", dstGrns);
  checkUnique("PO number", plans.primaryorders ?? [], "orderNo", dstPos);
  checkUnique("project id", plans.projects ?? [], "projectId", dstProjects);

  for (const [collection, docs] of Object.entries(plans)) {
    const ids = new Set((await existing(collection)).map((d) => String(d._id)));
    for (const d of docs) {
      if (ids.has(String(d._id))) {
        tally(`${collection} already present (will refresh)`);
      }
    }
  }
  for (const d of logInserts) {
    if (dstLogs.some((x) => String(x._id) === String(d._id))) throw new Error(`Inventory log _id collision ${d._id}`);
  }

  /* ── counters: next challan / GRN must not collide with the imported set ── */
  const maxSeq = (docs: Document[], field: string, prefix: string) =>
    docs.reduce((max, d) => {
      const m = String(d[field] ?? "").match(new RegExp(`^${prefix}(\\d+)$`));
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
  const nextChallan = Math.max(maxSeq(dstChallans, "challanNo", "CH-"), maxSeq(plans.challans ?? [], "challanNo", "CH-"));
  const nextGrn = Math.max(maxSeq(dstGrns, "grnNo", "GRN-"), maxSeq(plans.grns ?? [], "grnNo", "GRN-"));
  const counterPlan = [
    { _id: "challan", seq: nextChallan },
    { _id: "grn", seq: nextGrn },
  ];

  /* ── summary ── */
  const excluded = {
    projects: srcProjects.length - projects.length,
    primaryorders: srcPos.length - pos.length,
    challans: srcChallans.length - challans.length,
    grns: srcGrns.length - grns.length,
    projectsitelogs: srcSiteLogs.length - siteLogs.length,
    stocklots: srcLots.length - lots.length,
    inventorylogs: srcLogs.length - logs.length,
  };
  console.log("── excluded rows (Dream Home / QA probes) ──");
  for (const [k, v] of Object.entries(excluded)) console.log(`  ${String(v).padStart(4)}  ${k}`);
  console.log("\n── plan ──");
  for (const [k, n] of [...counts].sort()) console.log(`  ${String(n).padStart(4)}  ${k}`);
  console.log(`  ${String(logUpdates.length).padStart(4)}  inventory logs updated`);
  console.log(`  ${String(logInserts.length).padStart(4)}  inventory logs inserted`);
  for (const [c, docs] of Object.entries(plans).sort()) console.log(`  ${String(docs.length).padStart(4)}  ${c} written`);
  console.log(`\ncounters: challan=${nextChallan} grn=${nextGrn}`);
  if (warnings.length) console.log(`\nwarnings:\n  ${warnings.join("\n  ")}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(__dirname, "..", "..", "backups");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `merge-ops-${TARGET_DB}-${stamp}-${APPLY ? "applied" : "dryrun"}.json`);
  writeFileSync(file, JSON.stringify({
    source: SOURCE_DB, target: TARGET_DB, applied: APPLY, includeDreamHome: INCLUDE_DH,
    poRenumber, dhChallanRenumber,
    sourceCounters: srcCounters.length, targetCounters: dstCounters.length,
    excluded, counts: Object.fromEntries(counts), warnings,
    plans: Object.fromEntries(Object.entries(plans).map(([k, v]) => [k, v.map((d) => ({ _id: d._id, label: d.challanNo ?? d.grnNo ?? d.orderNo ?? d.projectId ?? d.productId ?? d.vendorName ?? d.companyName ?? d.name }))])),
    logUpdates: logUpdates.map((u) => ({ _id: u._id, productId: u.set.productId, quantity: u.set.quantity, dispatch: u.set.quantityToDispatch })),
    logInserts: logInserts.map((d) => ({ _id: d._id, productId: d.productId, quantity: d.quantity, dispatch: d.quantityToDispatch })),
    counters: counterPlan,
    report,
  }, null, 2));
  console.log(`\nfull report: ${file}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written.");
    await client.close();
    await srcClient.close();
    return;
  }

  /* ── apply ── */
  console.log("\n── applying ──");
  const upsertDoc = async (collection: string, doc: Document) => {
    await dst.collection(collection).updateOne({ _id: doc._id }, { $set: stripId(doc) }, { upsert: true });
  };

  // Master data is insert-only: an existing live row is never modified.
  for (const c of ["customers", "vendors", "employees"]) {
    for (const d of plans[c] ?? []) {
      await dst.collection(c).updateOne({ _id: d._id }, { $setOnInsert: stripId(d) }, { upsert: true });
    }
    if (plans[c]?.length) console.log(`  ${c} inserted: ${plans[c].length}`);
  }
  for (const c of ["projects", "primaryorders", "grns", "projectsitelogs", "stocklots"]) {
    for (const d of plans[c] ?? []) await upsertDoc(c, d);
    if (plans[c]?.length) console.log(`  ${c} written: ${plans[c].length}`);
  }

  // The live DB still carries an old unique index on (project, dispatchDate)
  // that the current schema dropped in favour of (project, dispatchDate, source).
  try {
    await dst.collection("challans").dropIndex("project_1_dispatchDate_1");
    console.log("  dropped stale index challans.project_1_dispatchDate_1");
  } catch (err) {
    if (!/index not found|ns not found/i.test(String((err as Error).message))) throw err;
  }
  for (const d of plans.challans ?? []) await upsertDoc("challans", d);
  if (plans.challans?.length) console.log(`  challans written: ${plans.challans.length}`);

  for (const u of logUpdates) {
    await dst.collection("inventorylogs").updateOne({ _id: u._id }, { $set: u.set });
  }
  for (const d of logInserts) await dst.collection("inventorylogs").insertOne(d);
  console.log(`  inventory logs updated: ${logUpdates.length}`);
  console.log(`  inventory logs inserted: ${logInserts.length}`);

  const counters = dst.collection<{ _id: string; seq: number }>("counters");
  for (const c of counterPlan) await counters.updateOne({ _id: c._id }, { $set: { seq: c.seq } }, { upsert: true });
  console.log(`  counters seeded: ${counterPlan.map((c) => `${c._id}=${c.seq}`).join(", ")}`);

  console.log("\nDone.");
  await client.close();
  await srcClient.close();
}

main().catch((err) => {
  console.error(`MERGE FAILED: ${(err as Error).message}`);
  process.exit(1);
});
