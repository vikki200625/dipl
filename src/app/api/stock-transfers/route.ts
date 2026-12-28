import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { StockTransfer } from "@/server/models/stock-transfer";
import { getAuthenticatedUser, errorResponse, successResponse, paginatedResponse, parsePaginationParams, prefixRegex } from "@/lib/api-utils";
import { createStockTransfer, TransferError, type TransferParty, type CreateTransferInput } from "@/server/services/stock-transfer";
import { presentFor } from "@/server/services/project-access";

/** Shared by POST (create) and PATCH (edit) — both take the same shape. */
export function parseTransferBody(body: Record<string, unknown>): CreateTransferInput {
  const fromType: TransferParty = body.fromType === "project" ? "project" : "inventory";
  const toType: TransferParty = body.toType === "project" ? "project" : "inventory";
  const lines: CreateTransferInput["lines"] = Array.isArray(body.lines)
    ? (body.lines as { material?: string; quantity?: unknown; pieces?: unknown; billingType?: unknown }[]).map((l) => ({
        material: String(l.material ?? ""),
        quantity: Number(l.quantity),
        pieces: l.pieces,
        billingType:
          l.billingType === "non-billable" || l.billingType === "billable" ? (l.billingType as "billable" | "non-billable") : undefined,
      }))
    : [];
  return {
    fromType,
    fromProject: typeof body.fromProject === "string" ? body.fromProject : undefined,
    toType,
    toProject: typeof body.toProject === "string" ? body.toProject : undefined,
    lines,
    date: body.date ? new Date(body.date as string) : undefined,
    senderName: typeof body.senderName === "string" ? body.senderName.trim() || undefined : undefined,
    senderPhone: typeof body.senderPhone === "string" ? body.senderPhone.trim() || undefined : undefined,
    receiverName: typeof body.receiverName === "string" ? body.receiverName.trim() || undefined : undefined,
    receiverPhone: typeof body.receiverPhone === "string" ? body.receiverPhone.trim() || undefined : undefined,
    notes: typeof body.notes === "string" ? body.notes.trim() || undefined : undefined,
  };
}

/** Project Managers may only move material in or out of the projects assigned to them. */
export function transferInPmScope(user: { role: string; assignedProjects?: unknown[] }, input: CreateTransferInput): boolean {
  if (user.role !== "PROJECT_MANAGER") return true;
  const assigned = (user.assignedProjects || []).map(String);
  // Taking stock out of the godown is a dispatch: a PM raises a Requirement for that instead.
  if (input.fromType !== "project") return false;
  if (!assigned.includes(String(input.fromProject))) return false;
  if (input.toType === "project" && !assigned.includes(String(input.toProject))) return false;
  return true;
}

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
  return paginatedResponse(presentFor(user, data), total, page, limit);
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.transfer")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const body = await req.json();
  const input = parseTransferBody(body);
  if (!transferInPmScope(user, input)) return errorResponse("Project not found", "NOT_FOUND", 404);

  try {
    const transfer = await createStockTransfer(input, user.id);
    return successResponse(presentFor(user, transfer), 201);
  } catch (err) {
    if (err instanceof TransferError) return errorResponse(err.message, "VALIDATION_ERROR", 400);
    throw err;
  }
}
