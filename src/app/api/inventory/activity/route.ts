import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { AuditLog } from "@/server/models/audit-log";
import { Material } from "@/server/models/material";
import { getAuthenticatedUser, errorResponse, paginatedResponse, parsePaginationParams } from "@/lib/api-utils";

/**
 * A readable "what changed" feed for the material catalogue — stock added,
 * dispatched, returned, corrected, edited or removed — built from the same
 * AuditLog entries every one of those actions already writes (materials.ts,
 * inventory/adjust, inventory/stock/[id], projects/[id]/dispatch, .../return).
 */

const MODULES = ["materials", "project_site_logs", "stock_transfers"];

interface MaterialLite {
  _id: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
}

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, skip } = parsePaginationParams(params);

  const filter: Record<string, unknown> = { module: { $in: MODULES } };

  const [rows, total] = await Promise.all([
    AuditLog.find(filter).populate("user", "name").sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    AuditLog.countDocuments(filter),
  ]);

  // "materials" module rows carry the Material's own _id as recordId; "project_site_logs"
  // rows instead carry the dispatch/return entry's id, with the material's *code* in
  // newValue.material — so the two need resolving against the catalogue differently.
  const materialIds = rows.filter((r) => r.module === "materials" && r.recordId).map((r) => String(r.recordId));
  const materialCodes = rows
    .filter((r) => r.module === "project_site_logs")
    .map((r) => (r.newValue as Record<string, unknown> | undefined)?.material)
    .filter((v): v is string => typeof v === "string");

  const [byId, byCode] = await Promise.all([
    Material.find({ _id: { $in: materialIds.filter((id) => mongoose.isValidObjectId(id)) } })
      .select("productId name size unit countedUnit countedUnitSize")
      .lean<MaterialLite[]>(),
    Material.find({ productId: { $in: materialCodes } })
      .select("productId name size unit countedUnit countedUnitSize")
      .lean<MaterialLite[]>(),
  ]);
  const idMap = new Map(byId.map((m) => [String(m._id), m]));
  const codeMap = new Map(byCode.map((m) => [m.productId, m]));

  const items = rows.map((r) => {
    const nv = (r.newValue ?? {}) as Record<string, unknown>;
    const pv = (r.previousValue ?? {}) as Record<string, unknown>;
    const material =
      r.module === "materials" ? idMap.get(String(r.recordId)) : codeMap.get(String(nv.material ?? ""));

    let label = "Changed";
    let detail: string | undefined;
    let qtyDelta: number | undefined;

    if (r.module === "materials") {
      if (r.action === "create") {
        label = "Material added";
        const q = Number(nv.quantity);
        if (q > 0) qtyDelta = q;
      } else if (r.action === "delete") {
        label = "Material removed";
        detail = typeof pv.name === "string" ? pv.name : undefined;
      } else if (r.action === "adjust") {
        if (nv.delta !== undefined) {
          label = "Quantity corrected";
          qtyDelta = Number(nv.delta);
          detail = typeof nv.reason === "string" ? nv.reason : undefined;
        } else {
          label = "Stock added";
          qtyDelta = Number(nv.quantity) || 0;
          detail = typeof nv.reason === "string" ? nv.reason : undefined;
        }
      } else if (r.action === "update") {
        if (pv.purchasePrice !== undefined && nv.purchasePrice !== undefined && pv.purchasePrice !== nv.purchasePrice) {
          label = "Rate edited";
          detail = `₹${pv.purchasePrice} → ₹${nv.purchasePrice}`;
          if (typeof nv.rateReason === "string") detail += ` · ${nv.rateReason}`;
        } else {
          label = "Material edited";
        }
      }
    } else if (r.module === "project_site_logs") {
      if (r.action === "create") {
        label = "Dispatched to project";
        qtyDelta = -(Number(nv.quantity) || 0);
        if (nv.billingType === "non-billable") detail = "non-billable";
      } else if (r.action === "update" && nv.deliveryStatus === "delivered") {
        label = "Delivery confirmed";
      } else if (r.action === "update" && nv.rate !== undefined && pv.rate !== undefined && nv.rate !== pv.rate) {
        label = "Dispatch rate edited";
        detail = `₹${pv.rate} → ₹${nv.rate}`;
        if (typeof nv.reason === "string") detail += ` · ${nv.reason}`;
      }
    } else if (r.module === "stock_transfers") {
      label = "Stock transferred";
      const lineCount = Number(nv.lines) || 0;
      detail = `${nv.transferNo ?? ""} · ${nv.from ?? ""} → ${nv.to ?? ""} · ${lineCount} line${lineCount === 1 ? "" : "s"}`;
    }

    return {
      _id: String(r._id),
      createdAt: r.createdAt,
      user: (r.user as unknown as { name?: string } | null)?.name ?? "—",
      material: material ? { productId: material.productId, name: material.name, size: material.size, unit: material.unit, countedUnit: material.countedUnit, countedUnitSize: material.countedUnitSize } : null,
      label,
      detail,
      qtyDelta,
    };
  });

  return paginatedResponse(items, total, page, limit);
}
