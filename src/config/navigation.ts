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
  KeyRound,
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

const holdsAny = (permissions: readonly string[], required?: Permission | Permission[]) =>
  !required || (Array.isArray(required) ? required : [required]).some((p) => permissions.includes(p));

/** Whether a menu entry is for this person: their role's hand-picked pages, then the page's own permission. */
export function canSeeNavItem(item: NavItem, role: string | null | undefined, permissions: readonly string[]): boolean {
  const allowed = role ? ROLE_PAGE_ALLOWLIST[role] : undefined;
  return (!allowed || allowed.includes(item.href)) && holdsAny(permissions, item.permission);
}

/** The first page someone should land on: the control room if they may open it, else the first entry in their own menu. */
export function getHomeHref(role: string | null | undefined, permissions: readonly string[]): string {
  const items = navigation.flatMap((g) => g.items).filter((i) => canSeeNavItem(i, role, permissions));
  return items.some((i) => i.href === "/app") ? "/app" : items[0]?.href ?? "/app";
}

/** Menu pages a role reaches through links on its own pages, without having them in its menu. */
const LINKED_PAGES: Record<string, string[]> = {
  // Supplier invoices, opened from purchase orders and the stock ledger.
  PROCUREMENT: ["/invoices"],
};

/** Pages that aren't in the menu, or whose sub-pages need something different from their parent. */
const EXTRA_PAGE_RULES: Record<string, Permission | Permission[]> = {
  "/projects/new": "project.create",
  "/challans/active": ["inventory.view", "dashboard.view", "purchase_request.create"],
  "/transfers": ["inventory.view", "inventory.transfer"],
  "/bundles": "inventory.view",
  "/inventory/warehouses": "warehouse.view",
  "/sites": "site.view",
  "/customers": "customer.view",
  "/contacts": ["customer.view", "vendor.view"],
};

/**
 * Whether this person can open the page at this path. A menu page has to be one of their role's
 * hand-picked pages; then the most specific permission rule decides. Detail pages (a transfer, a
 * challan) go by permission alone, because people are linked to them from elsewhere.
 */
export function canOpenPage(pathname: string, role: string | null | undefined, permissions: readonly string[]): boolean {
  const allowed = role ? ROLE_PAGE_ALLOWLIST[role] : undefined;
  const isMenuPage = navigation.some((g) => g.items.some((i) => i.href === pathname));
  if (allowed && isMenuPage && !allowed.includes(pathname) && !LINKED_PAGES[role!]?.includes(pathname)) return false;
  const rules: Record<string, Permission | Permission[] | undefined> = {
    ...Object.fromEntries(navigation.flatMap((g) => g.items).map((i) => [i.href, i.permission])),
    ...EXTRA_PAGE_RULES,
  };
  const match = Object.keys(rules)
    .filter((href) => pathname === href || pathname.startsWith(href + "/"))
    .sort((x, y) => y.length - x.length)[0];
  return !match || holdsAny(permissions, rules[match]);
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
      { label: "AI settings", href: "/admin/ai", icon: KeyRound, permission: "settings.edit" },
      { label: "Audit trail", href: "/admin/audit-logs", icon: ScrollText, permission: "audit.view" },
    ],
  },
];
