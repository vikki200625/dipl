import { Inventory } from "@/server/models/inventory";
import { Warehouse } from "@/server/models/warehouse";
import { Project } from "@/server/models/project";
import { InventoryLog } from "@/server/models/inventory-log";
import { Material } from "@/server/models/material";
import { computeEconomics } from "@/server/services/project-economics";

export interface PinSku {
  code: string;
  description: string;
  qty: number;
  unit: string;
  value: number;
}

export interface MapLocation {
  id: string;
  type: "WAREHOUSE" | "PROJECT";
  code: string;
  name: string;
  address: string;
  lat: number | null;
  lng: number | null;
  stockValue: number;
  skuCount: number;
  topSkus: PinSku[];
  status?: string;
  projectId?: string;
  projectCode?: string;
  projectName?: string;
  completionPct?: number;
  earned?: number;
  contribution?: number;
  materialVariance?: number | null;
}

type Line = { key: string; sku: string; name: string; unit: string; qty: number; value: number };

function summarise(lines: Line[]) {
  const held = lines.filter((l) => l.qty > 0);
  return {
    stockValue: held.reduce((s, l) => s + l.value, 0),
    skuCount: new Set(held.map((l) => l.sku)).size,
    topSkus: held
      .sort((a, b) => b.value - a.value)
      .slice(0, 6)
      .map((l) => ({ code: l.sku, description: l.name, qty: l.qty, unit: l.unit, value: l.value })),
  };
}

export async function mapLocations(): Promise<MapLocation[]> {
  const [warehouses, projects, whLines, godownLogs, materialDocs, { economics, materials: projectMaterials }] =
    await Promise.all([
    Warehouse.find({ isDeleted: { $ne: true } }).lean<
      { _id: unknown; name: string; location?: string; latitude?: number; longitude?: number; status: string }[]
    >(),
    Project.find({ isDeleted: { $ne: true } }).lean<
      {
        _id: unknown;
        projectId: string;
        name: string;
        location?: string;
        latitude?: number;
        longitude?: number;
        status: string;
        progress?: number;
      }[]
    >(),
    Inventory.aggregate([
      { $match: { quantity: { $gt: 0 } } },
      { $lookup: { from: "products", localField: "product", foreignField: "_id", as: "p" } },
      { $unwind: "$p" },
      {
        $project: {
          warehouse: 1,
          quantity: 1,
          sku: "$p.sku",
          name: "$p.name",
          unit: "$p.unit",
          rate: { $ifNull: ["$p.purchasePrice", 0] },
        },
      },
    ]),
    InventoryLog.find({ quantityToDispatch: { $gt: 0 } }).lean<
      { material: unknown; productId: string; quantityToDispatch: number; purchasePrice: number; totalValueExact?: string }[]
    >(),
    Material.find({}, "productId name unit").lean<{ _id: unknown; productId: string; name: string; unit: string }[]>(),
    computeEconomics(),
  ]);

  const out: MapLocation[] = [];

  // InventoryLog is the single godown pool (it carries no warehouse), so its
  // available Material stock is shown on the pinned godown warehouse pin.
  const godown = warehouses.find((w) => w.latitude != null && w.longitude != null) ?? warehouses[0];
  const materialById = new Map(materialDocs.map((m) => [String(m._id), m]));
  const godownLines: Line[] = godownLogs.map((l) => {
    const m = materialById.get(String(l.material));
    return {
      key: l.productId,
      sku: l.productId,
      name: m?.name ?? l.productId,
      unit: m?.unit ?? "",
      qty: l.quantityToDispatch,
      value: l.totalValueExact ? Number(l.totalValueExact) : l.quantityToDispatch * l.purchasePrice,
    };
  });

  for (const w of warehouses) {
    const lines: Line[] = [
      ...whLines
        .filter((l) => String(l.warehouse) === String(w._id))
        .map((l) => ({ key: l.sku, sku: l.sku, name: l.name, unit: l.unit, qty: l.quantity, value: l.quantity * l.rate })),
      ...(godown && String(w._id) === String(godown._id) ? godownLines : []),
    ];
    out.push({
      id: String(w._id),
      type: "WAREHOUSE",
      code: "WH",
      name: w.name,
      address: w.location ?? "",
      lat: w.latitude ?? null,
      lng: w.longitude ?? null,
      status: w.status,
      ...summarise(lines),
    });
  }

  // A project is pinned by its own latitude/longitude (set on the project form);
  // the map drops it until both are present. Its stock is the material still at
  // the project — delivered, minus consumed and returned — from the same
  // economics rows the project screens use.
  for (const p of projects) {
    const eco = economics.find((e) => e.id === String(p._id));
    const bySku = new Map<string, Line>();
    for (const r of projectMaterials) {
      if (r.projectId !== String(p._id) || !(r.balance > 0)) continue;
      const cur = bySku.get(r.sku) ?? { key: r.sku, sku: r.sku, name: r.name, unit: r.unit, qty: 0, value: 0 };
      cur.qty += r.balance;
      cur.value += r.balanceValue;
      bySku.set(r.sku, cur);
    }
    out.push({
      id: String(p._id),
      type: "PROJECT",
      code: p.projectId,
      name: p.name,
      address: p.location ?? "",
      lat: p.latitude ?? null,
      lng: p.longitude ?? null,
      status: p.status,
      projectId: String(p._id),
      projectCode: p.projectId,
      projectName: p.name,
      completionPct: eco?.progress ?? p.progress ?? 0,
      earned: eco?.earned ?? 0,
      contribution: eco?.contribution ?? 0,
      materialVariance: eco?.boq.materialVariance ?? null,
      ...summarise([...bySku.values()]),
    });
  }

  return out;
}
