# Bug Report — FireSafe ERP

**Date:** 23 November 2026
**Environment:** Local development — Next.js 16.3.8 (Turbopack), MongoDB `dipl_local` on `127.0.0.1:27017`, next-auth v5 JWT sessions.
**Method:** Smoke coverage of all 41 dashboard pages and ~75 GET APIs, authenticated API edge-case probing, database integrity queries, three parallel source audits (API routes, frontend, services), and headless-Chromium visual inspection of 10 pages at 1440×900.

**Status key:**
- **Verified** — reproduced against the running app or observed in live database data.
- **Code-proven** — confirmed by reading the implementation; not exercised at runtime to avoid further mutating demo data.

---

## 1. Summary

| Severity | Count | Headline |
|----------|-------|----------|
| High | 7 | Predictable passwords, cross-project data leak, negative stock, duplicated stock credits, dead-user sessions, broken site form, silent save failures |
| Medium | 11 | Triggerable 500s, bad data accepted, workflow bypass, dashboard corruption, schema mismatch, mass assignment, non-transactional posting, cost revaluation |
| Low / UX | 18 | Misleading labels, stale form values, accessibility gaps, date handling, numbering races, audit gaps |

**Overall assessment:** Navigation, rendering and happy-path CRUD are healthy — every page returned 200 with no console errors, broken images or horizontal overflow. The defects are concentrated in **input validation**, **authorisation scoping**, and **write atomicity** (stock and order state changes). The highest-priority fixes are BUG-001 through BUG-005.

> **Note on pre-existing work:** uncommitted changes in `src/app/api/primary-orders/route.ts` and `src/server/services/order-no.ts` (an atomic order-number counter) were already present when this audit began and were left untouched.

---

## 2. High-severity defects

### BUG-001 — Users created without a password get a universal default password
**Severity:** High · **Status:** Verified · **Component:** Authentication / user management
**Location:** `src/app/api/users/route.ts:49`

**Description**
User creation silently falls back to a hard-coded password when the request omits `password`: `bcrypt.hash(body.password || "password123", 12)`. The UI does not surface this, so any account created without an explicit password is immediately guessable.

**Reproduction**
1. `POST /api/users` with a valid `name`, `email`, `role` and **no** `password` field → `201`.
2. Sign in at `/login` with that username and password `password123` → redirect to `/app` (successful session).

**Actual:** Account is created and login succeeds with a publicly known password.
**Expected:** Password should be required, or a one-time random password should be generated and returned/ communicated out of band.
**Impact:** Trivial account takeover if an admin ever leaves the field blank.
**Suggested fix:** Reject creation when `password` is missing (`400 VALIDATION_ERROR`) or generate a cryptographically random temporary password with a forced-reset flag.

---

### BUG-002 — Project Managers can read any project's financial reports and material ledger
**Severity:** High · **Status:** Verified · **Component:** RBAC / project reporting
**Location:** `projects/[id]/report/pdf/route.ts:11-16`, `projects/[id]/report/excel/route.ts:11-16`, `projects/[id]/report/grn/route.ts:11-15`, `projects/[id]/materials/route.ts:25-34`
**Compare with (correct):** `projects/[id]/overview/route.ts:14-16`, `projects/[id]/route.ts:14-15`, `projects/route.ts:23-24` — these apply `scopeFn` against `user.assignedProjects`.

**Description**
`PROJECT_MANAGER` legitimately holds `project.view`, but only the project list, detail and overview endpoints apply the `assignedProjects` scope. The report exports and expected-materials endpoint check the permission only, so a PM can request any of the other projects by ID.

**Reproduction**
1. Sign in as `neha.pm@dipl.in / admin123` (assigned only to `PRJ-2024-001` and `PRJ-2024-003`; `GET /api/projects` returns 2 rows).
2. `GET /api/projects/<unassigned-project-id>/report/pdf` → **200** with contract value, costs, earned revenue and contribution.
3. `/report/excel`, `/report/grn` and `/materials` → also **200**.
4. Control: `GET /api/projects/<unassigned-project-id>/overview` → **404 NOT_FOUND**, proving the scope exists elsewhere.

**Actual:** Full financial disclosure across projects. **Expected:** 404 for any project not in `assignedProjects`.
**Impact:** Cross-project financial and commercial data leak; contract values and margins exposed to a role meant to see only its own jobs.
**Suggested fix:** Extract the scope check into a shared helper and apply it to every `/api/projects/[id]/*` handler, including all report exports.

---

### BUG-003 — Direct dispatch ignores available stock and drives `quantityToDispatch` negative
**Severity:** High · **Status:** Verified (live data + source) · **Component:** Inventory / dispatch
**Location:** `src/app/api/projects/[id]/dispatch/route.ts:47,52-53,74,95-97`

**Description**
The handler computes `available = log?.quantityToDispatch ?? 0`, but only the `requestOnly:true` branch uses it with a conditional `$gte` reservation. The immediate-dispatch branch (`requestOnly:false`) decrements the full requested quantity unconditionally, hard-codes `shortQty = 0`, and creates an `in_transit` entry even if no `InventoryLog` exists. `Material.findById` also ignores `isActive`, so retired materials can be dispatched.

**Evidence in live data**
- Material `PF-177` (`G.I.PIPES 150MM GI HEAVY [JINDAL]`, id `6b040492d241e5b89f2a597b`) has `InventoryLog.quantity: 601` and `quantityToDispatch: **-119**`.
- Dispatch logs on 23 Nov 2026: 600 @09:19, 60 @09:56, **600 @09:57**, 60 @10:35 — the third 600-unit dispatch was made with only ~540 available.
- The stock detail page computes `sentOut = 601 - (-119) = 720`, more than was ever received.

**Expected:** Dispatch should be capped at availability, with the remainder raised as a `MaterialShortage`, as the `requestOnly` path already does.
**Impact:** Negative inventory, phantom dispatches, wrong project allocation and valuation.
**Suggested fix:** Apply the same guarded `$inc` used in the reservation branch; compute `shortQty` for both paths; reject when no inventory row exists; use `findOne({_id, isActive:true})`.

---

### BUG-004 — Primary-order delivery is non-atomic; concurrent confirmations duplicate stock credits
**Severity:** High · **Status:** Verified (live data) · **Component:** Procurement / inventory
**Location:** `src/app/api/primary-orders/[id]/deliver/route.ts:25-33, 35-51, 86-91`

**Description**
Delivery confirmation does `findById` → `status !== "delivered"` check → ledger writes → `order.save()`. There is no atomic claim on the status, so two overlapping requests both pass the guard and both write the full line set. Different orders for the same material also clobber each other because new quantities are computed from a stale snapshot and written with `$set`.

**Evidence in live data**
- Order `PO-0031` (`6b014be5cf37cbb1eec359f4`) has **2 lines** (PVC-045 ×12, PVC-044 ×3).
- It has **6 `ProjectSiteLog`s** with note `From order PO-0031`, created in three batches at `07:44:37.529`, `.536` and `.570` — two extra copies of each line.
- The project was credited 36 and 9 units instead of 12 and 3, inflating economics, GRNs and challans.

**Expected:** Exactly one set of site logs and audit entry per order regardless of concurrent calls.
**Impact:** Inventory/economic corruption that propagates into GRNs, challans and project profitability.
**Suggested fix:** Atomically claim the order first — `findOneAndUpdate({_id, status:{$ne:"delivered"}}, {$set:{status:"delivered", deliveredAt, deliveredBy}})` — and only then write side effects, or wrap the whole operation in a transaction (contrast `postInvoice`, which correctly uses a status-guarded claim).

---

### BUG-005 — Deactivated or deleted users keep a fully privileged session
**Severity:** High · **Status:** Verified · **Component:** Authentication / RBAC
**Location:** `src/lib/auth.ts:50-56`

**Description**
The JWT callback re-reads role and permissions from the database on every request (good for immediacy), but `User.findById(token.id)` and `Role.findById(dbUser.role)` apply no `isActive`/`isDeleted` filter. Worse, when `dbUser` is null (hard-deleted), the `if (dbUser)` block is skipped and the **old** `token.role` / `token.permissions` from the JWT remain in force until expiry.

**Reproduction**
1. Sign in as the PM demo user; session reports `role: PROJECT_MANAGER`, `permissions: ["project.view"]`.
2. Admin: `PATCH /api/users/<pm-id>` with `{"isActive":false}` → 200.
3. The PM's very next request still returns `role: PROJECT_MANAGER` with the same permissions. (Flag restored to `true` after the test.)

**Expected:** Deactivation should immediately strip permissions or invalidate the session; a missing user should yield no role/permissions.
**Impact:** Off-boarded staff retain access for the lifetime of the token (30 days). A deactivated **admin** would keep full access.
**Suggested fix:** Query with `{_id, isActive:true, isDeleted:{$ne:true}}` and explicitly clear `token.role`/`token.permissions`/`token.assignedProjects` when the user or role no longer resolves.

---

### BUG-006 — Site creation form cannot succeed with normal input
**Severity:** High · **Status:** Verified · **Component:** Frontend form / sites
**Location:** `src/app/(dashboard)/sites/page.tsx:130-149, 250-254, 327-348`; model `src/server/models/site.ts:32-35`

**Description**
The `Site` model requires `siteId` (unique), `project` (ObjectId ref) and `customer` (ObjectId ref). The form marks none of these as required: `handleSave` only checks `if (!form.name)`, and Project/Customer are free-text inputs labelled "ObjectId reference" rather than selects populated from the API.

**Reproduction**
1. Sites → Add Site → enter only a Name → Create.
2. `POST /api/sites` returns 400 (`siteId: Path 'siteId' is required`, plus cast errors on project/customer).
3. The response is discarded, the modal closes and the list refreshes unchanged — no error message.

**Expected:** Form validates all required fields, offers pickers for project and customer, auto-generates `siteId`, and displays API errors.
**Impact:** The primary way to create a site is effectively unusable.
**Suggested fix:** Mirror the project form pattern (server-generated ID, select inputs from `/api/projects` and `/api/customers`, required validation) and surface the API error.

---

### BUG-007 — Failed mutations are silently treated as successes across the UI
**Severity:** High · **Status:** Verified (code) · **Component:** Frontend forms (systemic)
**Locations:** `vendors/page.tsx:79-93`, `customers/page.tsx:74-88`, `tasks/page.tsx:79-93`, `service/page.tsx:88-102`, `admin/users/page.tsx:100-121`, `admin/roles/page.tsx:72-82`, `delivery-issues/page.tsx:33-38`, `dispatches/page.tsx:92-97`

**Description**
These handlers do `await apiPost(...) / apiPatch(...)` without inspecting `res.success`, then unconditionally close the modal and call `refetch()`. Any 400/403/409 is invisible to the user.

**Reproduction**
1. Use a viewer-only account (or submit a duplicate value).
2. Open Vendors → Add Vendor → submit valid-looking data.
3. API returns 403 (or 409); the modal closes, no vendor appears, no message is shown.

**Expected:** Keep the modal open, display the returned error message, and only close/refresh on success.
**Impact:** Users believe records were saved when they were not; errors are undiagnosable. This amplifies every validation bug in this report.
**Suggested fix:** Introduce a shared `useMutation` helper that checks `res.success`, exposes `error`, and is used by all create/update handlers.

---

## 3. Medium-severity defects

### BUG-008 — Unescaped search regex causes HTTP 500 on multiple list endpoints
**Location:** `src/lib/api-handler.ts:40-44`, `src/lib/api-utils.ts:66-72`, and the same pattern in `materials/route.ts:43-51`, `dispatches/route.ts:23-26`, `users/route.ts:25-30`, `search/route.ts:15-18`, `inventory/stock/route.ts:37-49`.
**Details:** The user's `search` term is interpolated straight into MongoDB `$regex` with no escaping and no try/catch. `GET /api/search?q=[a`, `/api/projects?search=[a`, `/api/materials?search=[a`, `/api/customers?search=(` and `/api/users?search=[a` all returned **500**. `inventory/route.ts:12,29` is the only place that escapes correctly. Regex-heavy input is also a ReDoS/DoS vector.
**Fix:** Escape regex metacharacters centrally (`str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')`) and wrap list queries in try/catch returning 400.

### BUG-009 — Invalid date in cost creation returns 500
**Location:** `src/app/api/projects/[id]/costs/route.ts:30`
**Details:** `date: body.date ? new Date(body.date) : new Date()` is unvalidated, and `ProjectCost.create` sits outside any try/catch. `POST .../costs` with `"date":"not-a-date"` → Mongoose `CastError` → **500** instead of a 400 validation error. **Fix:** validate with `Number.isFinite(new Date(body.date).getTime())` and wrap in try/catch.

### BUG-010 — Invalid ObjectId returns 500 on 12 detail endpoints
**Location:** `src/lib/api-handler.ts:81-98` (`handleGet`), used by customers, vendors, employees, roles, users, categories, products, sites, tasks, service-requests, site-visits and warehouses. Also `users/[id]/route.ts:19,43,46` and `audit-logs/route.ts:19`.
**Details:** `handleGet` never calls `mongoose.isValidObjectId(id)`, so `GET /api/customers/bad-id` throws `CastError` → **500** with an empty body. All 12 endpoints were confirmed. `PATCH` mostly returns 400 via a catch, but `/api/users/bad-id` PATCH still returns 500. **Fix:** validate the ID at the top of `handleGet`/`handleUpdate` and return 404.

### BUG-011 — Negative quantity and price accepted when creating a material
**Location:** `src/app/api/materials/route.ts:92-113`; `src/server/models/inventory-log.ts:26-28`
**Details:** `const qtyNum = Number(quantity) || 0` / `priceNum` have no sign check, and `InventoryLog` has no `min:0` on its numeric fields. `POST /api/materials` with `quantity:-5, purchasePrice:-2` returned **201**, creating negative stock and negative valuation. **Fix:** enforce `>= 0` (quantity `> 0` if appropriate) at both route and schema level.

### BUG-012 — Dispatch can jump straight from "requested" to "delivered"
**Location:** `src/app/api/dispatches/[id]/deliver/route.ts:25-33`
**Details:** The handler rejects only already-delivered entries; it never requires `deliveryStatus === "in_transit"`. Verified: raised a `requestOnly:true` requirement (status `requested`), then `PATCH /api/dispatches/<id>/deliver` → **200**; the entry counted toward project allocation without ever being sent or notifying the site. **Fix:** reject anything other than `in_transit` with 409 `INVALID_STATE`.

### BUG-013 — `Infinity` quantities corrupt the CEO dashboard's lifetime PO value
**Location:** `src/app/api/primary-orders/route.ts:74-92`; `src/app/(dashboard)/ceo/page.tsx:131`
**Details:** Line validation uses `!(l.quantity > 0)`, and `Infinity > 0` is `true`. Live orders `PO-0013` and `PO-0014` contain `quantity: Infinity / amount: Infinity`. `SUM(totalAmount)` therefore evaluates to `Infinity`, which JSON serialises as `null`; the card then falls back to its zero-state copy. This produces the visible glitch **"TOTAL POS 108 / No orders placed yet"**. **Fix:** require `Number.isFinite(quantity)` and `Number.isFinite(rate)`; add a schema-level guard; repair the two existing documents.

### BUG-014 — Pagination metadata becomes `null` on non-numeric input
**Location:** `src/lib/api-utils.ts:66-72`
**Details:** `parseInt("abc")` → `NaN`; `Math.max(1, NaN)` → `NaN`, which is serialised as `null`. Verified: `GET /api/customers?page=abc` → `"pagination":{"page":null,...}`. `limit=0` and `limit=-1` silently clamp to 1; out-of-range pages report the requested page with an empty result. **Fix:** fall back to defaults when `Number.isNaN`, and clamp limit to a sensible range.

### BUG-015 — `MaterialShortage` schema disagrees with persisted statuses
**Location:** `src/server/models/material-shortage.ts:17,34`; `material-shortages/[id]/route.ts:17`
**Details:** The schema allows only `["open","ordered"]`, but the DB contains 3 records with `status:"fulfilled"` and a `primaryOrder` field the schema doesn't define. The default list query filters `status:"open"`, so they are invisible; PATCH rejects `"fulfilled"`; any `.save()` would fail enum validation. **Fix:** add `fulfilled` to the enum, add `primaryOrder` to the schema, and migrate existing records.

### BUG-016 — Mass assignment through `$set: body`
**Location:** `src/lib/api-handler.ts:138-177` (used by `projects/[id]`, `roles/[id]` and others)
**Details:** The raw request body is spread into `$set` with no allow-list. A caller can overwrite `projectId` (which creation explicitly generates server-side), `createdBy`, `isDeleted`, or `permissions` on a role. `UpdateOptions` also has no `scopeFn`, unlike list/get — so if a PM is ever granted `project.edit`, they could edit unassigned projects. **Fix:** maintain an explicit per-model allow-list of editable fields and add scope support to `handleUpdate`.

### BUG-017 — Invoice posting is not transactional
**Location:** `src/server/services/procurement.ts:31-58`
**Details:** `postInvoice` flips the invoice to `posted` via an atomic claim (good), then performs stock movements, product price updates and PO `receivedQty` updates line by line with no transaction or compensation. A transient failure on line *k* leaves lines 1..k-1 applied, the rest missing, and the invoice permanently `posted` — retry is rejected by the `status:"draft"` claim. **Fix:** wrap the side effects in a MongoDB transaction or add a compensating rollback/retry state.

### BUG-018 — Search and filter helpers lack query validation
**Location:** `src/lib/api-handler.ts:35-71`
**Details:** `sort` is taken verbatim from the query (`?sort=` produces `sortObj[""] = 1`), `filterFn` output is `Object.assign`-ed over the base filter and can override `isDeleted: {$ne:true}`, and `countDocuments` runs in `Promise.all` with the page query so the total can disagree with the rows under concurrent writes. **Fix:** whitelist sort fields and constrain filter keys.

### BUG-037 — Receipts overwrite the single price, revaluing all old stock at the newest rate
**Severity:** Medium · **Status:** Verified (code) · **Component:** Inventory valuation / pricing
**Location:** `src/server/services/procurement.ts:57`, `src/app/api/primary-orders/[id]/deliver/route.ts:43-48`; consumers at `stock.ts:38`, `locations.ts:81,129`, `project-report-excel.ts:281,298`, `projects/[id]/dispatch/route.ts:54-57`.

**Description**
There is no cost layer, batch, FIFO or weighted-average. Both receipt paths overwrite one scalar price:
- Posting a supplier invoice: `Product.updateOne(..., { $set: { purchasePrice: line.rate } })`.
- Confirming a primary order: `purchasePrice: line.rate, totalValue: newQty * line.rate`.

Because `totalValue` is recomputed as *total quantity × newest rate*, every unit ever received is silently revalued. Live example: `PF-177` had 600 units at an older rate; a 1-unit delivery at ₹1,627 reset `totalValue` to `601 × 1627 = ₹977,827`.

**Worked example from the question:** buy 10 @ ₹100, then 10 @ ₹200. True cost = ₹3,000 (average ₹150). The system stores ₹200 and reports 20 × ₹200 = **₹4,000**. An outbound dispatch then defaults its rate to that same ₹200 — at cost, with no margin — because `sellingPrice` is defined in `src/server/models/product.ts:14,40` and seeded in `seed.ts:114-123` but **never read anywhere else in the application**. There is also no customer-sales flow: `/api/invoices` handles *supplier* invoices (`VendorInvoice`).

**Expected:** retain per-receipt cost layers (FIFO/weighted average) for valuation, and use an explicit selling price or margin when quoting an outbound sale.
**Fix (decided 24 Nov 2026):** implement **FIFO** cost layers — each receipt keeps its own rate and quantity, stock is consumed oldest-first, and valuation uses the layers actually on hand. Also apply a real selling price/margin on outbound dispatch instead of `purchasePrice`. The user explicitly rejected the current "sell the ₹100 pipe at ₹200" behaviour. *Implementation pending.*

---

## 4. Low-severity and UX defects

| ID | Defect | Location | Detail / fix |
|----|--------|----------|--------------|
| BUG-019 | Global search project result opens the list, not the project | `components/layout/global-search.tsx:106-114` | `go()` discards the result `_id` and pushes the list route for every type. Use `/projects/<id>` for project entries. |
| BUG-020 | Catalogue shows lifetime received qty as current stock | `inventory/products/page.tsx:172-204` | API returns `quantity` (lifetime) and `available` (remaining). Table uses `quantity` for both Qty and Value. Use `available`. |
| BUG-021 | Fetch errors render as "No data found" | `hooks/use-api.ts:54-56`, `components/ui/data-table.tsx:62-67` | `error` is set but never destructured by list pages; a 403 looks like an empty dataset. Add an error state to `DataTable`. |
| BUG-022 | "Raise PO" from a shortage doesn't prefill the material | `procurement/page.tsx:503-508` → `procurement/new/page.tsx:161-171` | Link passes only `destination/project`; the form prefills lines only from `restock`. Pass material + short quantity. |
| BUG-023 | Changing a PO line's SKU keeps the old rate | `components/procurement/line-editor.tsx:71-74` | `rate: l.rate || np.purchasePrice` — once typed, the rate never updates for the new product. |
| BUG-024 | Invoice PO pickup hardcodes 18% GST | `invoices/page.tsx:75-79` | Every expanded line gets `"18"`, ignoring the supplier's actual rate. |
| BUG-025 | Flat dispatch view drops all but the first project per date | `dispatches/page.tsx:127-138` | `byDate()` buckets by date but stores `project` from the first row; same-day dispatches to other projects are mislabelled. |
| BUG-026 | "Overdue by 0d" off-by-one | `incoming-orders-bell.tsx:43,49`, `procurement/incoming/page.tsx:53` | `Math.ceil` on a 10-minute-overdue order yields `-0`; use `Math.max(1, Math.ceil(...))` for positive days. |
| BUG-027 | Bundle settle doesn't accumulate duplicate component lines | `services/bundles.ts:75-104` | Validation checks each line against unchanged consumed/returned; apply loop then adds 6+6=12 on a 10-unit component. De-duplicate/aggregate input lines first. |
| BUG-028 | Bundle dispatch stock check is non-atomic | `services/bundles.ts:16-55` | Snapshot pre-check then sequential decrements; a mid-loop failure leaves stock removed with no `BundleInstance`. Use a transaction. |
| BUG-029 | Challan share-token race | `services/challan.ts:40-48` | Non-unique index; two concurrent callers generate different tokens and last write wins, breaking already-sent WhatsApp links. Use a unique index + conditional claim. |
| BUG-030 | Report exports put rupee values in quantity columns | `project-report-excel.ts:173-200`, `project-report-pdf.ts:260-261,291-293` | Detail rows print quantities, TOTAL row prints `materialAllocated`/`materialConsumed` (value sums) in the same column. Separate value and quantity columns. |
| BUG-031 | Audit trail gaps | `services/whatsapp.ts:359-396,463-471`; `material-shortages/[id]/route.ts:19` | WhatsApp delivery confirmation, delivery-issue creation and shortage status changes write no `AuditLog`. `createAuditLog` also swallows all errors (`lib/audit.ts:22-24`). |
| BUG-032 | Date fields default to UTC, not local date | `invoices/page.tsx:48`, `procurement/page.tsx:96`, `projects/[id]/page.tsx:259` | `new Date().toISOString().slice(0,10)` is tomorrow's local date in the Americas after 5pm. Use a local-date formatter. |
| BUG-033 | Form labels are not associated with inputs | `components/ui/form-field.tsx:10-62` | Bare `<label>` with no `htmlFor`; inputs have no `id`. Clicking a label does nothing and inputs have no accessible name. |
| BUG-034 | GRN and challan numbers are count-based | `grns/route.ts:98-126`, `services/challan.ts:24-26` | `countDocuments()+1` reuses numbers after deletion; relies on the E11000 retry. Use a persistent `$inc` counter (as the new `order-no.ts` does for POs). |
| BUG-035 | `markDispatchInTransit` flips status before touching stock | `services/dispatch-send.ts:19-26` | No `quantityToDispatch >= entry.quantity` guard; a failed decrement leaves an in-transit dispatch with no stock movement. Same pattern as BUG-003. |
| BUG-036 | Soft-deleted products still resolve in catalogue lookups | `services/catalog.ts:33-36` vs `:83-92` | `resolveCatalogItems` omits `isDeleted`, `catalogItemsExist` requires it — a project can display an item it can no longer re-add. |

---

## 5. Data-integrity observations

These are not code defects but confirm the impact of the above:

- `inventorylogs` contains one negative `quantityToDispatch` (`PF-177`, -119) — evidence for BUG-003. It was **left in place** as evidence.
- `primaryorders` contains two records with `Infinity` totals (`PO-0013`, `PO-0014`) — evidence for BUG-013. Left in place.
- `materialshortages` contains 3 `fulfilled` rows invisible to the default view — evidence for BUG-015. Left in place.
- No duplicate business keys (`orderNo`, `poNumber`, `projectId`, `invoiceNo`, `grnNo`, `challanNo`, `serviceId`, `materials.productId`) and no orphaned `project`/`material`/`vendor` references were found.
- The 500 responses caused by BUG-008/009/010 appear in `next dev` logs as unhandled `CastError` / `MongoServerError` stack traces.

---

## 6. Recommended fix order

1. **BUG-001, BUG-005** — credential and session security.
2. **BUG-002** — authorisation scoping across every project sub-route.
3. **BUG-003, BUG-004, BUG-028, BUG-035** — stock write atomicity and availability guards.
4. **BUG-006, BUG-007** — make the UI trustworthy (show errors, usable site form).
5. **BUG-008 – BUG-012** — input validation and correct status codes.
6. **BUG-013** — repair the two `Infinity` orders, then add finite-number validation.
7. **BUG-037** — introduce cost layers and a real selling-price/margin model; correct historical valuations.
8. Everything else, grouped by module.

---

## 7. Verification notes

- All runtime tests used the demo accounts `admin / admin` and `neha.pm@dipl.in / admin123`.
- Records created for testing (prefixed `SMOKE-`, `EDGE-`, `TKT-SMOKE-`, plus one GRN and a temporary `isActive` change) were deleted or restored afterwards. Final scan: **zero test leftovers**.
- The temporary user deactivation used to verify BUG-005 was reverted; the PM account is `isActive: true`.
- No source files were modified during the audit.
- The dev server was left running; headless Chromium was stopped.

---

## 8. Implementation update — 24 November 2026

The billable / non-billable record flow described above has now been implemented:

- `ProjectSiteLog` gained `billingType` (`billable` | `non-billable`) and `referenceNo`; all 123 existing site logs were migrated (97 billable, 26 non-billable).
- `POST /api/projects/[id]/dispatch` now **always** creates the project line (previously a zero-stock requirement created only a shortage), locks non-billable rates to 0, accepts an optional `referenceNo`, and rejects invalid billing types. `markDispatchInTransit` now refuses to drive `quantityToDispatch` negative.
- **GRN is quantity-only**: Rate and Amount columns removed from the workbook and the GRN detail page; rows are grouped into "Billable materials" and "Non-billable materials — free of charge" sections with separate subtotals and a combined quantity total. Material codes are shown so rows can be matched to the register.
- **New Supply Register** (`/api/projects/[id]/report/supply-register`, Excel or `?format=pdf`) lists every dispatch at every status with billing type, codes, quantities, rates (billable only), references and delivery confirmations. Added to the project page Download menu. Project Managers are scoped to their assigned projects on this endpoint.
- Challans now mark free-issue rows and suppress their value cells.
- `/api/dispatches/summary` no longer counts `requested` requirements as dispatched.

**Still outstanding:** FIFO cost layers (the decision recorded under BUG-037) have not been implemented.
