import { NextRequest } from "next/server";
import type { PipelineStage } from "mongoose";
import { connectDB } from "@/server/db/connection";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, paginatedResponse, parsePaginationParams, searchCondition } from "@/lib/api-utils";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, sort, search, skip } = parsePaginationParams(params);

  // Build aggregation pipeline: join inventory_logs → materials
  const pipeline: PipelineStage[] = [
    {
      $lookup: {
        from: "materials",
        localField: "material",
        foreignField: "_id",
        as: "mat",
      },
    },
    { $unwind: "$mat" },
    { $match: { "mat.isActive": true } },
  ];

  // Filter by sheet
  if (params.get("sheet")) {
    pipeline.push({ $match: { "mat.sheet": params.get("sheet") } });
  }

  // Text search across productId, name, make, size — contains per token, so
  // "Equal Tee" / "030" find CPVC-030 instead of demanding a field prefix.
  const condition = searchCondition(["productId", "mat.name", "mat.make", "mat.size"], search);
  if (condition) {
    pipeline.push({ $match: condition });
  }

  // Project into flat shape
  pipeline.push({
    $project: {
      productId: 1,
      name: "$mat.name",
      category: "$mat.category",
      make: "$mat.make",
      size: "$mat.size",
      unit: "$mat.unit",
      countedUnit: "$mat.countedUnit",
      countedUnitSize: "$mat.countedUnitSize",
      sheet: "$mat.sheet",
      quantity: 1,
      quantityToDispatch: 1,
      purchasePrice: 1,
      purchasePriceExact: 1,
      // Value of stock still in the warehouse, from its price lots (exact text when stored).
      // Lines not yet refreshed fall back to available quantity × stored price until they are.
      totalValueExact: 1,
      totalValue: {
        $cond: [{ $ifNull: ["$totalValueExact", false] }, "$totalValue", { $multiply: ["$quantityToDispatch", "$purchasePrice"] }],
      },
    },
  });

  // Sort
  const sortField = sort || "-totalValue";
  const sortObj: Record<string, 1 | -1> = {};
  if (sortField.startsWith("-")) sortObj[sortField.slice(1)] = -1;
  else sortObj[sortField] = 1;

  // Count total before pagination
  const countPipeline: PipelineStage[] = [...pipeline, { $count: "total" as const }];
  const [countResult] = await InventoryLog.aggregate(countPipeline);
  const total = countResult?.total ?? 0;

  pipeline.push({ $sort: sortObj }, { $skip: skip }, { $limit: limit });

  const data = await InventoryLog.aggregate(pipeline);

  return paginatedResponse(data, total, page, limit);
}
