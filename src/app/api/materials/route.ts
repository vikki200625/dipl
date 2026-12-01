import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { Material } from "@/server/models/material";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, paginatedResponse, successResponse, parsePaginationParams, escapeRegex } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";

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

  if (search) {
    const escaped = escapeRegex(search);
    filter.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { make: { $regex: escaped, $options: "i" } },
      { modelNo: { $regex: escaped, $options: "i" } },
      { size: { $regex: escaped, $options: "i" } },
      { productId: { $regex: escaped, $options: "i" } },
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

    // A manually added material has no workbook sheet of its own — file it under its
    // category so it still shows up under that filter tab.
    if (!fields.sheet) fields.sheet = fields.category;

    const qtyNum = Number(quantity) || 0;
    const priceNum = Number(purchasePrice) || 0;
    if (!Number.isFinite(qtyNum) || qtyNum < 0) return errorResponse("Quantity cannot be negative", "VALIDATION_ERROR", 400);
    if (!Number.isFinite(priceNum) || priceNum < 0) return errorResponse("Purchase price cannot be negative", "VALIDATION_ERROR", 400);

    const material = await Material.create(fields);

    if (qtyNum > 0 || priceNum > 0) {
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
    }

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
