import { InventoryLog } from "@/server/models/inventory-log";
import { ProjectSiteLog } from "@/server/models/project-site-log";
import { createAuditLog } from "@/lib/audit";

type Failure = { ok: false; status: number; code: string; message: string };

/**
 * Turns a "requested" material requirement into a real dispatch: takes the
 * quantity off the material's quantityToDispatch and moves it to "in_transit"
 * — the point at which it actually leaves the warehouse.
 */
export async function markDispatchInTransit(id: string, userId: string): Promise<{ ok: true; entryId: string } | Failure> {
  const entry = await ProjectSiteLog.findOne({ _id: id, type: "dispatch" });
  if (!entry) return { ok: false, status: 404, code: "NOT_FOUND", message: "Dispatch not found" };
  if (entry.deliveryStatus !== "requested")
    return { ok: false, status: 409, code: "ALREADY_DISPATCHED", message: "This has already been dispatched" };

  // A reserved requirement already came off quantityToDispatch when it was raised.
  const log = entry.reserved ? null : await InventoryLog.findOne({ material: entry.material });
  if (!entry.reserved) {
    const available = log?.quantityToDispatch ?? 0;
    if (entry.quantity > available) {
      return { ok: false, status: 400, code: "INSUFFICIENT_STOCK", message: `Only ${available} available in inventory to dispatch` };
    }
  }

  entry.deliveryStatus = "in_transit";
  await entry.save();

  if (log) {
    await InventoryLog.updateOne({ _id: log._id }, { $inc: { quantityToDispatch: -entry.quantity } });
  }

  await createAuditLog({
    userId,
    action: "update",
    module: "project_site_logs",
    recordId: entry._id.toString(),
    newValue: { deliveryStatus: "in_transit" },
  });

  return { ok: true, entryId: entry._id.toString() };
}
