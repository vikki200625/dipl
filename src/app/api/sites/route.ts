import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { Site } from "@/server/models/site";
import { Project } from "@/server/models/project";
import { Customer } from "@/server/models/customer";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import { generateSiteId } from "@/server/services/site-id";
import { handleList } from "@/lib/api-handler";
import { SITE_FIELDS } from "@/config/writable-fields";

export async function GET(req: NextRequest) {
  return handleList(req, {
    model: Site as never,
    permission: "site.view",
    searchFields: ["name", "siteId", "city", "address"],
    populate: ["project", "customer", "siteEngineer"],
    filterFn: (p) => {
      const f: Record<string, unknown> = {};
      if (p.get("status")) f.status = p.get("status");
      if (p.get("project")) f.project = p.get("project");
      return f;
    },
  });
}

export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("site.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const raw = await req.json();
  const body = Object.fromEntries(Object.entries(raw).filter(([k]) => (SITE_FIELDS as readonly string[]).includes(k))) as Record<string, string>;
  if (!body.name) return errorResponse("Name is required", "VALIDATION_ERROR", 400);
  if (!mongoose.isValidObjectId(body.project)) return errorResponse("Choose a project", "VALIDATION_ERROR", 400);
  if (!mongoose.isValidObjectId(body.customer)) return errorResponse("Choose a customer", "VALIDATION_ERROR", 400);
  if (!(await Project.exists({ _id: body.project, isDeleted: { $ne: true } })))
    return errorResponse("Project not found", "VALIDATION_ERROR", 400);
  if (!(await Customer.exists({ _id: body.customer, isDeleted: { $ne: true } })))
    return errorResponse("Customer not found", "VALIDATION_ERROR", 400);

  try {
    // Site ID is always server-generated — the project's own ID plus a site sequence — never taken from the client.
    const siteId = await generateSiteId(body.project);
    const doc = await Site.create({ ...body, siteId, createdBy: user.id });

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: "sites",
      recordId: doc._id.toString(),
      newValue: { ...body, siteId },
    });

    return successResponse(doc, 201);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Create failed";
    if (msg.includes("E11000")) return errorResponse("That site ID already exists", "DUPLICATE", 409);
    return errorResponse(msg, "CREATE_ERROR", 400);
  }
}
