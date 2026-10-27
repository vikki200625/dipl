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
  Settings,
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
  Contact,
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

export const navigation: NavGroup[] = [
  {
    label: "Operate",
    items: [
      { label: "CEO Dashboard", href: "/ceo", icon: Crown, permission: "dashboard.view" },
      { label: "Control room", href: "/app", icon: LayoutGrid, permission: "dashboard.view" },
      { label: "Site tracking", href: "/site-tracking", icon: MapPinCheck, permission: "site.visit" },
      { label: "Tasks", href: "/tasks", icon: ListTodo, permission: "task.view" },
      { label: "Service requests", href: "/service", icon: Wrench, permission: "service.view" },
      { label: "Add PO", href: "/procurement/new", icon: FilePlus, permission: "purchase_order.create" },
      { label: "Invoice capture", href: "/invoices", icon: ScanLine, permission: "goods_receipt.view" },
    ],
  },
  {
    label: "See",
    items: [
      { label: "Projects", href: "/projects", icon: FolderKanban, permission: "project.view" },
      // { label: "Sites", href: "/sites", icon: MapPin, permission: "site.view" },
      { label: "Inventory", href: "/inventory", icon: Package, permission: "inventory.view" },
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
      { label: "Dispatched", href: "/dispatches", icon: Send, permission: "inventory.view" },
      { label: "SKU master", href: "/inventory/products", icon: Boxes, permission: "product.view" },
      { label: "Challans", href: "/challans", icon: FileText, permission: "inventory.view" },
      // { label: "Bundles", href: "/bundles", icon: PackageOpen, permission: "inventory.view" },
      { label: "Categories", href: "/inventory/categories", icon: Tags, permission: "product.view" },
      // { label: "Warehouses", href: "/inventory/warehouses", icon: Warehouse, permission: "warehouse.view" },
      { label: "Documents", href: "/documents", icon: FileBox, permission: "document.view" },
      { label: "SISOC map", href: "/sisoc", icon: Route, permission: "dashboard.view" },
    ],
  },
  {
    label: "People",
    items: [{ label: "Contacts", href: "/contacts", icon: Contact, permission: ["customer.view", "vendor.view"] }],
  },
  {
    label: "Administration",
    items: [
      { label: "Team", href: "/team", icon: Users, permission: "employee.view" },
      { label: "Users", href: "/admin/users", icon: UserCog, permission: "user.view" },
      { label: "Roles & permissions", href: "/admin/roles", icon: Shield, permission: "role.view" },
      { label: "Audit trail", href: "/admin/audit-logs", icon: ScrollText, permission: "audit.view" },
      { label: "Settings", href: "/admin/settings", icon: Settings, permission: "settings.view" },
    ],
  },
];
