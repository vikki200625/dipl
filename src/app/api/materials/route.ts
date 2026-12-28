import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { Material, BILLING_TYPES } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, paginatedResponse, successResponse, parsePaginationParams, searchCondition } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { allocateMaterialCode } from "@/server/services/material-code";
import { receiveLot } from "@/server/services/stock-lots";
import { refreshStockValue } from "@/server/services/stock-value";
import * as X from "@/lib/exact-money";
import { seesMoney } from "@/server/services/project-access";
import { isMetreUnit } from "@/lib/format";

/** What a new material may set. Stock, price and the active flag are handled separately. */
const CREATABLE_FIELDS = [
  "productId", "name", "category", "subCategory", "make", "modelNo", "unit", "billingType", "countedUnit",
  "countedUnitSize", "size", "mrp", "specs", "sheet", "srNo", "minStock",
];

/** Fields a catalogue search matches against (contains, per token — see searchCondition). */
const SEARCH_FIELDS = ["name", "productId", "size", "make", "modelNo"];

/**
 * Relevance rank for a search hit, so the exact code a user typed surfaces first
 * even inside a `limit=10` dropdown: exact productId > code prefix > exact name >
 * name prefix > code contains > name contains > size > the rest. Ties break on
 * productId ascending (CPVC-030 before CPVC-031…), never on creation date.
 */
function materialSearchScore(
  m: { productId?: unknown; name?: unknown; size?: unknown; make?: unknown; modelNo?: unknown },
  rawQuery: string,
): number {
  const q = rawQuery.trim().toLowerCase();
  const code = String(m.productId ?? "").toLowerCase();
  const name = String(m.name ?? "").toLowerCase();
  const size = String(m.size ?? "").toLowerCase();
  if (code === q || code.replace(/-/g, "") === q.replace(/[\s-]/g, "")) return 1000;
  if (code.startsWith(q)) return 500;
  if (name === q) return 400;
  if (name.startsWith(q)) return 300;
  if (code.includes(q)) return 250;
  if (name.includes(q)) return 200;
  if (size === q) return 150;
  if (size.includes(q)) return 100;
  if (String(m.make ?? "").toLowerCase().includes(q)) return 50;
  if (String(m.modelNo ?? "").toLowerCase().includes(q)) return 40;
  return 10; // token-by-token match across fields, no single field contains the whole query
}

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  // Anyone who raises requirements (e.g. a Project Manager) may search the godown to pick
  // items, but only through a pick-list view: no purchase prices, stock values or summary.
  const fullView = seesMoney(user) && user.permissions.includes("product.view");
  if (!fullView && !user.permissions.includes("purchase_request.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  if (!fullView && params.get("summary") === "true") return errorResponse("Forbidden", "FORBIDDEN", 403);

  // Summary mode — return counts per sheet/category + total stock value
  if (params.get("summary") === "true") {
    const [totalCount, sheets, categories, valueAgg] = await Promise.all([
      Material.countDocuments({ isActive: true }),
      Material.distinct("sheet", { isActive: true }),
      Material.distinct("category", { isActive: true }),
      InventoryLog.aggregate([
        {
          $group: {
            _id: null,
            // Exact decimal sum of the lot-based values — never the rounded numeric mirror.
            totalValue: { $sum: { $toDecimal: { $ifNull: ["$totalValueExact", { $toString: "$totalValue" }] } } },
            totalQty: { $sum: "$quantity" },
          },
        },
      ]),
    ]);
    return successResponse({
      total: totalCount,
      sheets,
      categories,
      stockValue: Number(valueAgg[0]?.totalValue?.toString() ?? 0),
      stockValueExact: valueAgg[0]?.totalValue?.toString() ?? "0",
      stockQty: valueAgg[0]?.totalQty ?? 0,
    });
  }

  const { page, limit, sort, search, skip } = parsePaginationParams(params);

  const filter: Record<string, unknown> = { isActive: true };

  if (params.get("sheet")) filter.sheet = params.get("sheet");
  if (params.get("category")) filter.category = params.get("category");

  // Contains-per-token, not prefix-only: "Equal Tee", "Tee", "030" and
  // "CPVC 030" must all find CPVC-030 ("CPVC Equal Tee"), which a ^-anchored
  // regex on any single field never would.
  const condition = searchCondition(SEARCH_FIELDS, search);
  if (condition) Object.assign(filter, condition);

  const sortObj: Record<string, 1 | -1> = {};
  if (sort.startsWith("-")) sortObj[sort.slice(1)] = -1;
  else sortObj[sort || "productId"] = 1;

  const searching = condition !== null;
  const query = Material.find(filter);
  if (!searching) query.sort(sortObj).skip(skip).limit(limit);
  const rows = await query.lean();

  let data = rows;
  let total = rows.length;
  if (searching) {
    // Rank every hit, then paginate — sorting/limiting in Mongo first would bury
    // the exact match (e.g. CPVC-030, one of 137 CPVC-* rows) below the newest 10.
    data = rows
      .map((m) => ({ m, score: materialSearchScore(m, search) }))
      .sort((a, b) => b.score - a.score || String(a.m.productId).localeCompare(String(b.m.productId)))
      .slice(skip, skip + limit)
      .map((x) => x.m);
  } else {
    total = await Material.countDocuments(filter);
  }

  // Attach inventory info (qty, price, date) from inventory_logs
  const materialIds = data.map((d) => d._id);
  const logs = await InventoryLog.find({ material: { $in: materialIds } }).lean();
  const logMap = new Map(logs.map((l) => [String(l.material), l]));

  const enriched = data.map((d) => {
    const log = logMap.get(String(d._id));
    return {
      ...d,
      stockId: log?._id?.toString() ?? null, // inventory-log id — what the stock quick-view opens by
      quantity: log?.quantity ?? 0, // lifetime total ever received
      available: log?.quantityToDispatch ?? 0, // what's actually left to dispatch right now
      purchasePrice: log?.purchasePrice ?? 0,
      totalValue: log?.totalValue ?? 0,
      addedAt: log?.addedAt ?? null,
    };
  });

  if (!fullView) {
    const picker = enriched.map((m) => ({
      _id: m._id,
      productId: m.productId,
      name: m.name,
      size: m.size,
      make: m.make,
      modelNo: m.modelNo,
      category: m.category,
      subCategory: m.subCategory,
      unit: m.unit,
      billingType: m.billingType,
      countedUnit: m.countedUnit,
      countedUnitSize: m.countedUnitSize,
      available: m.available,
    }));
    return paginatedResponse(picker, total, page, limit);
  }

  return paginatedResponse(enriched, total, page, limit);
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  try {
    const body: Record<string, unknown> = await req.json();
    const { quantity, purchasePrice, ...rest } = body;
    const fields = Object.fromEntries(Object.entries(rest).filter(([k]) => CREATABLE_FIELDS.includes(k)));

    // Opening stock is stock coming in, so it needs a stock permission as well as the catalogue one.
    if (Number(quantity) > 0 && !user.permissions.includes("inventory.receive") && !user.permissions.includes("inventory.adjust"))
      return errorResponse("You can add a material, but not its opening stock. Leave the quantity blank.", "FORBIDDEN", 403);

    // SKU is auto-generated from the category's code (CODE-NNN) unless an explicit
    // productId is supplied (e.g. bulk imports / migrations).
    if (!fields.productId || !String(fields.productId).trim()) {
      if (!fields.category || !String(fields.category).trim()) {
        return errorResponse("Category is required to auto-generate a code", "VALIDATION_ERROR", 400);
      }
      try {
        fields.productId = await allocateMaterialCode(String(fields.category));
      } catch (e) {
        return errorResponse(e instanceof Error ? e.message : "Could not generate code", "VALIDATION_ERROR", 400);
      }
    } else {
      fields.productId = String(fields.productId).trim();
    }

    // A manually added material has no workbook sheet of its own — file it under its
    // category so it still shows up under that filter tab.
    if (!fields.sheet) fields.sheet = fields.category;

    // Default every new SKU to billable; the form can mark it non-billable up front.
    if (fields.billingType === undefined || fields.billingType === "") fields.billingType = "billable";
    if (!(BILLING_TYPES as readonly string[]).includes(String(fields.billingType)))
      return errorResponse("Billing type must be billable or non-billable", "VALIDATION_ERROR", 400);

    const qtyNum = Number(quantity) || 0;
    // The typed price is kept exactly as entered — never rounded.
    const typedPrice = purchasePrice === undefined || purchasePrice === null || purchasePrice === "" ? "0" : String(purchasePrice).trim();
    let priceText: string;
    try {
      priceText = X.toText(X.assertStorable(X.exact(typedPrice)));
    } catch {
      return errorResponse("Enter a valid purchase price", "VALIDATION_ERROR", 400);
    }
    const priceNum = Number(priceText);
    if (!Number.isFinite(qtyNum) || qtyNum < 0) return errorResponse("Quantity cannot be negative", "VALIDATION_ERROR", 400);
    if (!Number.isFinite(priceNum) || priceNum < 0) return errorResponse("Purchase price cannot be negative", "VALIDATION_ERROR", 400);

    // Metres are never also counted in pieces.
    if (isMetreUnit(fields.unit as string | undefined)) {
      delete fields.countedUnit;
      delete fields.countedUnitSize;
    }
    // "Counted in" is optional, but half-set is meaningless — either both are given, or neither.
    if (fields.countedUnit && !fields.countedUnitSize)
      return errorResponse("Enter how many units make up one counted unit", "VALIDATION_ERROR", 400);
    if (fields.countedUnitSize !== undefined && fields.countedUnitSize !== "") {
      const size = Number(fields.countedUnitSize);
      if (!fields.countedUnit) return errorResponse("Enter what this material is counted in", "VALIDATION_ERROR", 400);
      if (!Number.isFinite(size) || size <= 0) return errorResponse("Units per counted unit must be a positive number", "VALIDATION_ERROR", 400);
      fields.countedUnitSize = size;
    } else {
      delete fields.countedUnitSize;
      delete fields.countedUnit;
    }

    const material = await Material.create(fields);

    // Every material gets a stock line, even at zero quantity/price — it's what the
    // catalogue's edit/delete and stock quick-view are keyed by, so without one the
    // material would be stuck: visible in the list, but unclickable forever.
    await InventoryLog.create({
      material: material._id,
      productId: material.productId,
      sheet: material.sheet,
      quantity: qtyNum,
      quantityToDispatch: qtyNum,
      purchasePrice: priceNum,
      purchasePriceExact: priceText,
      totalValue: 0,
      addedAt: new Date(),
    });
    // Opening stock is a price batch like any other, so it is costed FIFO from the first dispatch.
    if (qtyNum > 0) await receiveLot({ material: material._id, productId: material.productId, quantity: qtyNum, rate: priceText, referenceNo: "Opening stock" });
    await refreshStockValue(material._id);

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "materials",
      recordId: material._id.toString(),
      newValue: body,
    });

    return successResponse(material, 201);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Create failed";
    if (msg.includes("duplicate key") || msg.includes("E11000")) {
      return errorResponse("A material with this name, size, make and unit already exists", "DUPLICATE", 409);
    }
    return errorResponse(msg, "CREATE_ERROR", 400);
  }
}
