import { connectDB } from "@/server/db/connection";
import { Challan } from "@/server/models/challan";
import type { PieceMark } from "@/lib/pieces";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import "@/server/models/material";
import "@/server/models/project";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";

interface VehicleItem extends PieceMark {
  sku: string;
  name: string;
  size?: string;
  quantity: number;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  rate: number;
  value: number;
}

interface VehicleRow {
  _id: string;
  challanNo: string;
  vehicleNumber?: string;
  transportMode: string;
  ewayBillNo?: string;
  deliveryCost: number | null;
  dispatchDate: string;
  projectId: string;
  projectName: string;
  route: string;
  materialValue: number;
  items: VehicleItem[];
}

type ChallanDoc = {
  _id: unknown;
  challanNo: string;
  dispatchDate: string;
  transportMode: string;
  vehicleNumber?: string;
  ewayBillNo?: string;
  deliveryCost?: number;
  project: { _id?: unknown; projectId: string; name: string } | null;
};

type LogDoc = PieceMark & {
  project: unknown;
  productId: string;
  quantity: number;
  rate: number;
  value: number;
  date: Date;
  material: { name: string; size?: string; unit: string; countedUnit?: string; countedUnitSize?: number } | null;
};

const dayOf = (d: Date) => new Date(d).toISOString().slice(0, 10);

/** Vehicle movements sourced from challan transport details and their dispatched goods. */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view") && !user.permissions.includes("purchase_order.view"))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  // Project Managers only see vehicle movements for the projects assigned to them.
  const challanFilter = user.role === "PROJECT_MANAGER" ? { project: { $in: user.assignedProjects || [] } } : {};
  const challans = await Challan.find(challanFilter)
    .populate("project", "projectId name")
    .sort({ dispatchDate: -1, createdAt: -1 })
    .limit(300)
    .lean<ChallanDoc[]>();
  const withProject = challans.filter((c) => c.project);
  if (withProject.length === 0) return successResponse([] as VehicleRow[]);

  const days = withProject.map((c) => c.dispatchDate).sort();
  const projectIds = [...new Set(withProject.map((c) => String(c.project!._id ?? c.project)))];
  const logs = await ProjectSiteLog.find({
    type: "dispatch",
    deliveryStatus: { $in: ["in_transit", "delivered"] },
    project: { $in: projectIds },
    date: {
      $gte: new Date(`${days[0]}T00:00:00.000Z`),
      $lt: new Date(new Date(`${days[days.length - 1]}T00:00:00.000Z`).getTime() + 86_400_000),
    },
  })
    .populate("material", "name size unit countedUnit countedUnitSize")
    .sort({ date: 1 })
    .lean<LogDoc[]>();

  const byKey = new Map<string, LogDoc[]>();
  for (const l of logs) {
    const key = `${String(l.project)}|${dayOf(l.date)}`;
    byKey.set(key, [...(byKey.get(key) ?? []), l]);
  }

  const rows: VehicleRow[] = withProject.map((c) => {
    const own = byKey.get(`${String(c.project!._id ?? c.project)}|${c.dispatchDate}`) ?? [];
    const items: VehicleItem[] = own.map((l) => ({
      sku: l.productId,
      name: l.material?.name ?? l.productId,
      size: l.material?.size || undefined,
      quantity: l.quantity,
      pieces: l.pieces,
      piecesFor: l.piecesFor,
      sendId: l.sendId,
      unit: l.material?.unit ?? "",
      countedUnit: l.material?.countedUnit,
      countedUnitSize: l.material?.countedUnitSize,
      rate: l.rate,
      value: l.value ?? 0,
    }));
    return {
      _id: String(c._id),
      challanNo: c.challanNo,
      vehicleNumber: c.vehicleNumber,
      transportMode: c.transportMode,
      ewayBillNo: c.ewayBillNo,
      deliveryCost: c.deliveryCost ?? null,
      dispatchDate: c.dispatchDate,
      projectId: c.project!.projectId,
      projectName: c.project!.name,
      route: `Warehouse → Project · ${c.project!.name}`,
      materialValue: items.reduce((s, i) => s + i.value, 0),
      items,
    };
  });

  return successResponse(rows);
}
