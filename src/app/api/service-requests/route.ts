import { NextRequest } from "next/server";
import { ServiceRequest } from "@/server/models/service-request";
import { handleList, handleCreate } from "@/lib/api-handler";
import { CLOSED_SERVICE_STATUSES, SERVICE_REQUEST_FIELDS } from "@/config/writable-fields";

export async function GET(req: NextRequest) {
  return handleList(req, {
    model: ServiceRequest as never,
    permission: "service.view",
    searchFields: ["serviceId", "complaint", "equipment"],
    populate: ["customer", "site", "assignedTo"],
    filterFn: (p) => {
      const f: Record<string, unknown> = {};
      if (p.get("status")) f.status = p.get("status");
      if (p.get("customer")) f.customer = p.get("customer");
      if (p.get("priority")) f.priority = p.get("priority");
      return f;
    },
  });
}

export async function POST(req: NextRequest) {
  return handleCreate(req, {
    model: ServiceRequest as never,
    permission: "service.create",
    guard: (user, body) => {
      if (body.assignedTo && !user.permissions.includes("service.assign")) return "You can't assign service requests";
      if (CLOSED_SERVICE_STATUSES.includes(String(body.status)) && !user.permissions.includes("service.complete")) return "You can't complete or cancel service requests";
      return null;
    },
    fields: SERVICE_REQUEST_FIELDS,
    module: "service_requests",
  });
}
