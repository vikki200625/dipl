import {
  LayoutGrid,
  Crown,
  FolderKanban,
  // MapPin,
  MapPinCheck,
  ListTodo,
  Package,
  Boxes,
  Tags,
  // Warehouse,
  ArrowLeftRight,
  Wrench,
  Users,
  BarChart3,
  FileBox,
  UserCog,
  Shield,
  ScrollText,
  History,
  TrendingUp,
  ShoppingCart,
  ScanLine,
  Route,
  // PackageOpen,
  Send,
  FilePlus,
  FileText,
  ClipboardCheck,
  AlertTriangle,
  MessageCircle,
  ShieldAlert,
  Truck,
  Store,
  Trash2,
  Shuffle,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "./permissions";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** A single permission, or a list where having any one of them is enough. */
  permission?: Permission | Permission[];
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

/**
 * Roles other than Admin only ever see a hand-picked subset of pages, regardless of
 * which granular permissions their role carries — this keeps a permission flag shared
 * across pages (e.g. "inventory.view" also guarding Stock ledger, Dispatched, Challans)
 * from leaking an unrelated page into a role's sidebar just because the flag matches.
 */
export const ROLE_PAGE_ALLOWLIST: Record<string, string[]> = {
  PROJECT_MANAGER: ["/projects"],
  PROCUREMENT: [
    "/procurement",
    "/procurement/new",
    "/procurement/incoming",
    "/projects",
    "/inventory",
    "/grn",
    "/profitability",
    "/reports",
    "/inventory/low-stock",
    "/inventory/stock-movements",
    "/dispatches",
    "/delivery-issues",
    "/inventory/products",
    "/challans",
    "/transfers",
  ],
  TEAM: [
    "/app",
    "/projects",
    "/tasks",
    "/site-tracking",
    "/invoices",
    "/grn",
    "/dispatches",
    "/delivery-issues",
    "/challans",
    "/transfers",
    "/procurement",
    "/procurement/new",
    "/procurement/incoming",
    "/inventory",
    "/inventory/products",
    "/inventory/categories",
    "/inventory/low-stock",
    "/inventory/stock-movements",
    "/service",
    "/profitability",
    "/reports",
    "/documents",
    "/vendors",
    "/team",
    "/recycle",
  ],
};

/** The first page a role should land on — whatever shows first in their restricted sidebar. */
export function getHomeHref(role?: string | null): string {
  const allowed = role ? ROLE_PAGE_ALLOWLIST[role] : undefined;
  if (!allowed) return "/app";
  const firstItem = navigation.flatMap((g) => g.items).find((i) => allowed.includes(i.href));
  return firstItem?.href ?? "/app";
}

export const navigation: NavGroup[] = [
  {
    label: "Operate",
    items: [
      { label: "CEO Dashboard", href: "/ceo", icon: Crown, permission: "dashboard.view" },
      { label: "CEO Report", href: "/ceo/report", icon: History, permission: "dashboard.view" },
      { label: "Control room", href: "/app", icon: LayoutGrid, permission: "dashboard.view" },
      { label: "Tasks", href: "/tasks", icon: ListTodo, permission: "task.view" },
      { label: "WhatsApp", href: "/whatsapp", icon: MessageCircle, permission: "settings.view" },
    ],
  },
  {
    label: "Project management",
    items: [
      { label: "Projects", href: "/projects", icon: FolderKanban, permission: "project.view" },
      { label: "Invoice capture", href: "/invoices", icon: ScanLine, permission: "goods_receipt.view" },
      { label: "Service requests", href: "/service", icon: Wrench, permission: "service.view" },
      { label: "Site tracking", href: "/site-tracking", icon: MapPinCheck, permission: "site.visit" },
      { label: "Dispatched", href: "/dispatches", icon: Send, permission: "inventory.view" },
      { label: "Delivery issues", href: "/delivery-issues", icon: ShieldAlert, permission: "inventory.view" },
    ],
  },
  {
    label: "Procurement",
    items: [
      { label: "Add PO", href: "/procurement/new", icon: FilePlus, permission: "purchase_order.create" },
      { label: "DIPL Godown", href: "/inventory", icon: Package, permission: "inventory.view" },
      { label: "SKU master", href: "/inventory/products", icon: Boxes, permission: "product.view" },
      { label: "Logistics", href: "/procurement/incoming", icon: Truck, permission: "purchase_order.view" },
      { label: "Vendor master", href: "/vendors", icon: Store, permission: "vendor.view" },
    ],
  },
  {
    label: "See",
    items: [
      // { label: "Sites", href: "/sites", icon: MapPin, permission: "site.view" },
      { label: "GRN", href: "/grn", icon: ClipboardCheck, permission: "goods_receipt.view" },
      { label: "Procurement", href: "/procurement", icon: ShoppingCart, permission: "purchase_order.view" },
      { label: "Profitability", href: "/profitability", icon: TrendingUp, permission: "project.view" },
      { label: "Reports", href: "/reports", icon: BarChart3, permission: "report.view" },
    ],
  },
  {
    label: "Records",
    items: [
      { label: "Low stock", href: "/inventory/low-stock", icon: AlertTriangle, permission: "product.view" },
      { label: "Stock ledger", href: "/inventory/stock-movements", icon: ArrowLeftRight, permission: "inventory.view" },
      { label: "Challans", href: "/challans", icon: FileText, permission: "inventory.view" },
      { label: "Stock transfers", href: "/transfers", icon: Shuffle, permission: "inventory.view" },
      // { label: "Bundles", href: "/bundles", icon: PackageOpen, permission: "inventory.view" },
      { label: "Categories", href: "/inventory/categories", icon: Tags, permission: "product.view" },
      { label: "Deleted items", href: "/recycle", icon: Trash2, permission: "recycle.view" },
      // { label: "Warehouses", href: "/inventory/warehouses", icon: Warehouse, permission: "warehouse.view" },
      { label: "Documents", href: "/documents", icon: FileBox, permission: "document.view" },
      { label: "SISOC map", href: "/sisoc", icon: Route, permission: "dashboard.view" },
    ],
  },
  {
    label: "Administration",
    items: [
      { label: "Team", href: "/team", icon: Users, permission: "employee.view" },
      { label: "Users", href: "/admin/users", icon: UserCog, permission: "user.view" },
      { label: "Roles & permissions", href: "/admin/roles", icon: Shield, permission: "role.view" },
      { label: "Audit trail", href: "/admin/audit-logs", icon: ScrollText, permission: "audit.view" },
    ],
  },
];
