import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { StockTransfer } from "@/server/models/stock-transfer";
import { getAuthenticatedUser, errorResponse, successResponse, paginatedResponse, parsePaginationParams, prefixRegex } from "@/lib/api-utils";
import { createStockTransfer, TransferError, type TransferParty } from "@/server/services/stock-transfer";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.transfer") && !user.permissions.includes("inventory.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, skip, search } = parsePaginationParams(params);

  const filter: Record<string, unknown> = {};
  if (search.trim()) filter.transferNo = prefixRegex(search);
  // Project Managers only see transfers that touch one of their own projects.
  if (user.role === "PROJECT_MANAGER") {
    const assigned = user.assignedProjects || [];
    filter.$or = [{ fromProject: { $in: assigned } }, { toProject: { $in: assigned } }];
  }

  const [rows, total] = await Promise.all([
    StockTransfer.find(filter)
      .populate("fromProject", "projectId name")
      .populate("toProject", "projectId name")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    StockTransfer.countDocuments(filter),
  ]);

  const data = rows.map((r) => ({
    _id: r._id,
    transferNo: r.transferNo,
    date: r.date,
    fromType: r.fromType,
    fromProject: r.fromProject,
    toType: r.toType,
    toProject: r.toProject,
    lines: r.lines.length,
    totalValue: r.totalValue,
  }));
  return paginatedResponse(data, total, page, limit);
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.transfer")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();
  const fromType: TransferParty = body.fromType === "project" ? "project" : "inventory";
  const toType: TransferParty = body.toType === "project" ? "project" : "inventory";

  // Project Managers may only move material in or out of the projects assigned to them.
  if (user.role === "PROJECT_MANAGER") {
    const assigned = (user.assignedProjects || []).map(String);
    if (fromType === "project" && !assigned.includes(String(body.fromProject))) return errorResponse("Project not found", "NOT_FOUND", 404);
    if (toType === "project" && !assigned.includes(String(body.toProject))) return errorResponse("Project not found", "NOT_FOUND", 404);
  }

  const lines = Array.isArray(body.lines)
    ? body.lines.map((l: { material?: string; quantity?: unknown }) => ({ material: String(l.material ?? ""), quantity: Number(l.quantity) }))
    : [];

  try {
    const transfer = await createStockTransfer(
      {
        fromType,
        fromProject: typeof body.fromProject === "string" ? body.fromProject : undefined,
        toType,
        toProject: typeof body.toProject === "string" ? body.toProject : undefined,
        lines,
        date: body.date ? new Date(body.date) : undefined,
        notes: typeof body.notes === "string" ? body.notes.trim() || undefined : undefined,
      },
      user.id
    );
    return successResponse(transfer, 201);
  } catch (err) {
    if (err instanceof TransferError) return errorResponse(err.message, "VALIDATION_ERROR", 400);
    throw err;
  }
}
