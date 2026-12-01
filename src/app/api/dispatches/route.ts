import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { InventoryLog } from "@/server/models/inventory-log";
import { getAuthenticatedUser, errorResponse, paginatedResponse, parsePaginationParams, escapeRegex } from "@/lib/api-utils";

/**
 * Every dispatch (material sent out of inventory to a project site),
 * newest first — the data behind the "Dispatched" log page.
 */
export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, skip, search } = parsePaginationParams(params);

  const filter: Record<string, unknown> = { type: "dispatch" };
  if (params.get("project")) filter.project = params.get("project");

  // Project Managers only see dispatches for the projects assigned to them.
  if (user.role === "PROJECT_MANAGER") {
    const assigned = (user.assignedProjects || []).map(String);
    filter.project = filter.project
      ? (assigned.includes(String(filter.project)) ? filter.project : { $in: [] })
      : { $in: assigned };
  }

  if (search) {
    const re = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ productId: re }];
  }

  const [rows, total] = await Promise.all([
    ProjectSiteLog.find(filter)
      .populate("project", "projectId name")
      .populate("material", "name category make size unit")
      .populate("createdBy", "name")
      .sort({ date: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ProjectSiteLog.countDocuments(filter),
  ]);

  // Current stock on hand per material — so the dispatch log can show what's left, not just what went out.
  const materialIds = [...new Set(rows.map((r) => r.material && String((r.material as { _id: unknown })._id)).filter(Boolean))];
  const stockLogs = await InventoryLog.find({ material: { $in: materialIds } })
    .select("material quantityToDispatch")
    .lean<{ material: unknown; quantityToDispatch: number }[]>();
  const stockByMaterial = new Map(stockLogs.map((l) => [String(l.material), l.quantityToDispatch]));
  const withStock = rows.map((r) => ({
    ...r,
    available: r.material ? (stockByMaterial.get(String((r.material as { _id: unknown })._id)) ?? 0) : 0,
  }));

  return paginatedResponse(withStock, total, page, limit);
}
