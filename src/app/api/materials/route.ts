import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { Material, BILLING_TYPES } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, paginatedResponse, successResponse, parsePaginationParams, prefixRegex } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { allocateMaterialCode } from "@/server/services/material-code";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;

  // Summary mode — return counts per sheet/category + total stock value
  if (params.get("summary") === "true") {
    const [totalCount, sheets, categories, valueAgg] = await Promise.all([
      Material.countDocuments({ isActive: true }),
      Material.distinct("sheet", { isActive: true }),
      Material.distinct("category", { isActive: true }),
      InventoryLog.aggregate([
        { $group: { _id: null, totalValue: { $sum: "$totalValue" }, totalQty: { $sum: "$quantity" } } },
      ]),
    ]);
    return successResponse({
      total: totalCount,
      sheets,
      categories,
      stockValue: valueAgg[0]?.totalValue ?? 0,
      stockQty: valueAgg[0]?.totalQty ?? 0,
    });
  }

  const { page, limit, sort, search, skip } = parsePaginationParams(params);

  const filter: Record<string, unknown> = { isActive: true };

  if (params.get("sheet")) filter.sheet = params.get("sheet");
  if (params.get("category")) filter.category = params.get("category");

  if (search.trim()) {
    const re = prefixRegex(search);
    filter.$or = [
      { name: re },
      { make: re },
      { modelNo: re },
      { size: re },
      { productId: re },
    ];
  }

  const sortObj: Record<string, 1 | -1> = {};
  if (sort.startsWith("-")) sortObj[sort.slice(1)] = -1;
  else sortObj[sort || "productId"] = 1;

  const [data, total] = await Promise.all([
    Material.find(filter).sort(sortObj).skip(skip).limit(limit).lean(),
    Material.countDocuments(filter),
  ]);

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

  return paginatedResponse(enriched, total, page, limit);
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("product.create"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  try {
    const body = await req.json();
    const { quantity, purchasePrice, ...fields } = body;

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
    if (!(BILLING_TYPES as readonly string[]).includes(fields.billingType))
      return errorResponse("Billing type must be billable or non-billable", "VALIDATION_ERROR", 400);

    const qtyNum = Number(quantity) || 0;
    const priceNum = Number(purchasePrice) || 0;
    if (!Number.isFinite(qtyNum) || qtyNum < 0) return errorResponse("Quantity cannot be negative", "VALIDATION_ERROR", 400);
    if (!Number.isFinite(priceNum) || priceNum < 0) return errorResponse("Purchase price cannot be negative", "VALIDATION_ERROR", 400);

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
      totalValue: qtyNum * priceNum,
      addedAt: new Date(),
    });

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
