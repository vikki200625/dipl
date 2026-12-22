import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { runLedgerPage, type LedgerFilters } from "@/server/services/ledger";
import {
  getAuthenticatedUser,
  errorResponse,
  successResponse,
  paginatedResponse,
  parsePaginationParams,
} from "@/lib/api-utils";
import type { Permission } from "@/config/permissions";
import { recordMovement, MovementError } from "@/server/services/movements";

const TYPE_PERMISSION: Record<string, Permission> = {
  purchase: "inventory.receive",
  stock_in: "inventory.receive",
  site_return: "inventory.receive",
  stock_out: "inventory.issue",
  site_issue: "inventory.issue",
  consumed: "inventory.issue",
  transfer: "inventory.transfer",
  adjustment: "inventory.adjust",
  damaged: "inventory.adjust",
  lost: "inventory.adjust",
};

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, skip } = parsePaginationParams(params);

  const filters: LedgerFilters = {
    item: params.get("item") || undefined,
  };
  for (const k of ["product", "warehouse", "project"] as const) {
    const v = params.get(k);
    if (v && mongoose.isValidObjectId(v)) filters[k] = v;
  }
  const type = params.get("type");
  if (type && TYPE_PERMISSION[type]) filters.type = type;

  const [result] = await runLedgerPage(filters, skip, limit);
  return paginatedResponse(
    result?.data ?? [],
    result?.total[0]?.count ?? 0,
    page,
    limit
  );
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);

  const body = await req.json();
  const { product, warehouse, type, project, site, notes } = body;
  const quantity = Number(body.quantity);

  if (!mongoose.isValidObjectId(product) || !mongoose.isValidObjectId(warehouse) || !type || !Number.isFinite(quantity))
    return errorResponse("Missing required fields", "VALIDATION_ERROR", 400);
  const permission = TYPE_PERMISSION[type];
  if (!permission) return errorResponse("Unknown movement type", "VALIDATION_ERROR", 400);
  if (!user.permissions.includes(permission)) return errorResponse("Forbidden", "FORBIDDEN", 403);
  // Project Managers move material only through project-scoped transfers, never raw godown ledger rows.
  if (user.role === "PROJECT_MANAGER") return errorResponse("Forbidden", "FORBIDDEN", 403);

  try {
    const txn = await recordMovement({ type, product, warehouse, quantity, project, site, notes, userId: user.id });
    return successResponse(txn, 201);
  } catch (err) {
    if (err instanceof MovementError) return errorResponse(err.message, err.code, 400);
    throw err;
  }
}
