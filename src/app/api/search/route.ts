import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { Project } from "@/server/models/project";
import { Site } from "@/server/models/site";
import { Customer } from "@/server/models/customer";
import { Material } from "@/server/models/material";
import { Employee } from "@/server/models/employee";
import type { Permission } from "@/config/permissions";
import { getAuthenticatedUser, errorResponse, successResponse, prefixRegex } from "@/lib/api-utils";

export async function GET(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);

  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  // A single character is enough: prefix matching shows every record that starts with it.
  if (!q) return successResponse({ results: [] });

  const regex = prefixRegex(q);
  // Generous cap so one typed letter really does surface all the matching items.
  const limit = 100;

  // Each kind of record needs the same permission here as on its own page.
  const can = (p: Permission) => user.permissions.includes(p);
  const scope = user.role === "PROJECT_MANAGER" ? { _id: { $in: user.assignedProjects || [] } } : {};

  const [projects, sites, customers, materials, employees] = await Promise.all([
    can("project.view")
      ? Project.find({ ...scope, isDeleted: { $ne: true }, $or: [{ name: regex }, { projectId: regex }] })
          .select("name projectId status").limit(limit).lean()
      : [],
    can("site.view")
      ? Site.find({ isDeleted: { $ne: true }, $or: [{ name: regex }, { siteId: regex }, { city: regex }] })
          .select("name siteId status").limit(limit).lean()
      : [],
    can("customer.view")
      ? Customer.find({ isDeleted: { $ne: true }, $or: [{ companyName: regex }, { contactPerson: regex }] })
          .select("companyName contactPerson").limit(limit).lean()
      : [],
    can("product.view")
      ? Material.find({ isActive: true, $or: [{ name: regex }, { productId: regex }, { make: regex }, { size: regex }] })
          .select("name productId").limit(limit).lean()
      : [],
    can("employee.view")
      ? Employee.find({ isDeleted: { $ne: true }, $or: [{ name: regex }, { employeeId: regex }] })
          .select("name employeeId role").limit(limit).lean()
      : [],
  ]);

  return successResponse({
    results: [
      ...projects.map((p) => ({ type: "project", ...p })),
      ...sites.map((s) => ({ type: "site", ...s })),
      ...customers.map((c) => ({ type: "customer", ...c })),
      ...materials.map((m) => ({ type: "product", _id: m._id, name: m.name, sku: m.productId })),
      ...employees.map((e) => ({ type: "employee", ...e })),
    ],
  });
}
