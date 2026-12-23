import { NextRequest } from "next/server";
import { ServiceRequest } from "@/server/models/service-request";
import type { Permission } from "@/config/permissions";
import { handleGet, handleUpdate } from "@/lib/api-handler";
import { CLOSED_SERVICE_STATUSES, SERVICE_REQUEST_FIELDS } from "@/config/writable-fields";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleGet(id, {
    model: ServiceRequest as never,
    permission: "service.view",
    populate: ["customer", "site", "assignedTo"],
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleUpdate(id, req, {
    model: ServiceRequest as never,
    permission: "service.view",
    fields: SERVICE_REQUEST_FIELDS,
    module: "service_requests",
    // Seeing a request is not enough to change it; assigning and closing have permissions of their own.
    guard: (user, body, previous) => {
      const can = (p: Permission) => user.permissions.includes(p);
      const changes = (field: string) => field in body && String(body[field] ?? "") !== String(previous[field] ?? "");
      if (!can("service.create") && !can("service.assign") && !can("service.complete"))
        return "You can view service requests but not change them";
      if (changes("assignedTo") && !can("service.assign")) return "You can't assign service requests";
      if (changes("status") && [body.status, previous.status].some((s) => CLOSED_SERVICE_STATUSES.includes(String(s))) && !can("service.complete"))
        return "You can't complete, cancel or reopen service requests";
      return null;
    },
  });
}
