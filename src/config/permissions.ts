import { RoleCode } from "@/types";

export const ALL_PERMISSIONS = [
  "dashboard.view",
  "project.view",
  "project.create",
  "project.edit",
  "project.delete",
  "site.view",
  "site.create",
  "site.edit",
  "site.visit",
  "task.view",
  "task.create",
  "task.edit",
  "task.assign",
  "inventory.view",
  "inventory.edit",
  "inventory.issue",
  "inventory.receive",
  "inventory.transfer",
  "inventory.adjust",
  "product.view",
  "product.create",
  "product.edit",
  "product.delete",
  "warehouse.view",
  "warehouse.create",
  "warehouse.edit",
  "purchase_request.create",
  "purchase_order.view",
  "purchase_order.create",
  "purchase_order.approve",
  "purchase_order.delete",
  "recycle.view",
  "recycle.restore",
  "goods_receipt.view",
  "goods_receipt.create",
  "service.view",
  "service.create",
  "service.assign",
  "service.complete",
  "customer.view",
  "customer.create",
  "customer.edit",
  "vendor.view",
  "vendor.create",
  "vendor.edit",
  "employee.view",
  "employee.create",
  "employee.edit",
  "document.view",
  "report.view",
  "report.export",
  "user.view",
  "user.create",
  "user.edit",
  "role.view",
  "role.create",
  "role.edit",
  "audit.view",
  "settings.view",
  "settings.edit",
] as const;

/** Requests over the BOQ are decided by Team and Admin only. This goes by role, so it can't be ticked on for anyone else. */
export function canApproveOverBoq(role: string | null | undefined): boolean {
  return role === "ADMIN" || role === "TEAM";
}

/** Project reports carry costs and margins. Project Managers and Procurement never get them, whatever is ticked on their role. */
export function canDownloadReports(role: string | null | undefined, permissions: readonly string[]): boolean {
  if (!role || role === "PROJECT_MANAGER" || role === "PROCUREMENT") return false;
  return permissions.includes("report.view") || permissions.includes("report.export");
}

export type Permission = (typeof ALL_PERMISSIONS)[number];

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, Permission[]> = {
  ADMIN: [...ALL_PERMISSIONS],
  // Project Manager is scoped to the Projects page only, and within it to the
  // specific projects assigned on their user record (see User.assignedProjects).
  // On those projects they also update progress and costs, raise requirements, confirm
  // arrivals and transfer material; every one of those routes enforces the assigned-project scope.
  PROJECT_MANAGER: ["project.view", "project.edit", "purchase_request.create", "inventory.transfer"],
  // Procurement sees Projects, Inventory, GRN, Procurement, Profitability, Reports,
  // Low stock, Stock ledger, Dispatched, Delivery issues, SKU master and Challans —
  // view-only everywhere except raising a PO (see ROLE_PAGE_ALLOWLIST in navigation.ts).
  PROCUREMENT: [
    "project.view",
    "inventory.view",
    "goods_receipt.view",
    "purchase_order.view",
    "purchase_order.create",
    "product.view",
    "report.view",
  ],
  // Team works directly under the CEO: full operational access to projects,
  // stock, procurement, site/service work and reports, but no system
  // administration (users/roles/settings/audit). They also approve requests over the BOQ.
  TEAM: [
    "dashboard.view",
    "project.view",
    "project.delete",
    "inventory.view",
    "inventory.edit",
    "inventory.issue",
    "inventory.receive",
    "inventory.adjust",
    "inventory.transfer",
    "product.view",
    "product.create",
    "product.edit",
    "purchase_request.create",
    "purchase_order.view",
    "purchase_order.create",
    "purchase_order.delete",
    "goods_receipt.view",
    "goods_receipt.create",
    "recycle.view",
    "recycle.restore",
    "site.view",
    "site.visit",
    "task.view",
    "task.create",
    "task.edit",
    "service.view",
    "service.create",
    "service.assign",
    "service.complete",
    "report.view",
    "report.export",
    "document.view",
    "customer.view",
    "vendor.view",
    "employee.view",
  ],
};

