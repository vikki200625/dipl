"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { ChevronDown, MoreVertical, Menu, X } from "lucide-react";
import { navigation, ROLE_PAGE_ALLOWLIST, getHomeHref } from "@/config/navigation";
import { canApproveOverBoq } from "@/config/permissions";
import { BRAND } from "@/config/brand";
import { LogoMark, IconThemeToggle } from "@/components/brand";
import { Modal } from "@/components/ui/modal";
import { apiFetch } from "@/hooks/use-api";
import { useChangedProjects } from "@/hooks/use-project-changes";
import { GlobalSearch } from "./global-search";

const COLLAPSIBLE_GROUPS = new Set(navigation.map((g) => g.label));

function isActive(pathname: string, href: string) {
  if (href === "/app") return pathname === "/app";
  if (href === "/inventory") return pathname === "/inventory";
  // "Add PO" lives under /procurement, so the Procurement entry must not also light up on it.
  if (href === "/procurement") return pathname === href || (pathname.startsWith(href + "/") && pathname !== "/procurement/new");
  return pathname === href || pathname.startsWith(href + "/");
}

interface Badge {
  count: number;
  tone: string;
  /** Read after the number: "3 projects changed". */
  label: string;
}

/** The numbers at the end of a menu entry. Zeros are left out. */
function Badges({ list = [] }: { list?: Badge[] }) {
  const shown = list.filter((b) => b.count > 0);
  if (shown.length === 0) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1">
      {shown.map((b) => (
        <span
          key={b.label}
          title={`${b.count} ${b.label}`}
          className={clsx("min-w-5 rounded-full px-1.5 py-0.5 text-center text-[10.5px] font-semibold leading-none tracking-normal text-paper-50 tnum", b.tone)}
        >
          {b.count}
          <span className="sr-only"> {b.label}</span>
        </span>
      ))}
    </span>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const { data: session } = useSession();
  const [open, setOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => {
    const activeGroup = navigation.find((g) => g.items.some((i) => isActive(pathname, i.href)));
    return new Set(navigation.filter((g) => g.label !== activeGroup?.label).map((g) => g.label));
  });
  const permissions = (session?.user?.permissions as string[]) || [];
  const role = (session?.user as { role?: string } | undefined)?.role;
  const email = (session?.user as { email?: string } | undefined)?.email;
  // Some roles only ever see a hand-picked subset of pages — see ROLE_PAGE_ALLOWLIST.
  const allowedHrefs = role ? ROLE_PAGE_ALLOWLIST[role] : undefined;
  const visibleNavigation = allowedHrefs
    ? [{ label: "Workspace", items: navigation.flatMap((g) => g.items).filter((i) => allowedHrefs.includes(i.href)) }]
    : navigation;
  const homeHref = getHomeHref(role, permissions);
  const showsDispatches = permissions.includes("inventory.view") && (!allowedHrefs || allowedHrefs.includes("/dispatches"));
  const [activeChallans, setActiveChallans] = useState(0);

  // Same source as the "Active challans" card, so the two numbers always agree.
  // Re-read on navigation and when the tab regains focus to keep it current.
  useEffect(() => {
    if (!showsDispatches) return;
    let live = true;
    const load = () =>
      apiFetch("/api/challans/active")
        .then((j) => {
          if (live && j.success) setActiveChallans(j.data.length);
        })
        .catch(() => {});
    load();
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, [showsDispatches, pathname]);
  const changed = useChangedProjects(permissions.includes("project.view"));
  const canApprove = canApproveOverBoq(role);
  const [approvals, setApprovals] = useState(0);

  // Over-BOQ requests waiting for this user's decision.
  useEffect(() => {
    if (!canApprove) return;
    let live = true;
    const load = () =>
      apiFetch("/api/requirement-approvals")
        .then((j) => {
          if (live && j.success) setApprovals(j.data.length);
        })
        .catch(() => {});
    load();
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, [canApprove, pathname]);
  // Approvals sit on the page where this person decides them: the CEO dashboard if they have it, else Projects.
  const hasCeoPage = permissions.includes("dashboard.view") && (!allowedHrefs || allowedHrefs.includes("/ceo"));
  const approvalBadge = (tone: string): Badge => ({
    count: approvals,
    tone,
    label: `${approvals === 1 ? "request" : "requests"} over or outside the BOQ waiting for approval`,
  });
  const badges: Record<string, Badge[]> = {
    "/ceo": hasCeoPage ? [approvalBadge("bg-neg")] : [],
    "/projects": [
      { count: changed, tone: "bg-neg", label: `${changed === 1 ? "project" : "projects"} changed` },
      ...(hasCeoPage ? [] : [approvalBadge("bg-warn")]),
    ],
    "/dispatches": [{ count: activeChallans, tone: "bg-ink-900", label: `active ${activeChallans === 1 ? "challan" : "challans"}` }],
  };
  const initial = session?.user?.name?.trim().charAt(0).toUpperCase() || "?";

  function toggleGroup(label: string) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  }

  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setOpen(false);
    // Auto-expand whichever group holds the page just navigated to, so the active link
    // stays visible — but only on navigation, not on every render, so a manual tap to
    // collapse that same group afterwards (while staying on the page) actually sticks.
    const activeGroup = navigation.find((g) => g.items.some((i) => isActive(pathname, i.href)));
    if (activeGroup) {
      setCollapsedGroups((prev) => {
        if (!prev.has(activeGroup.label)) return prev;
        const next = new Set(prev);
        next.delete(activeGroup.label);
        return next;
      });
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  const panel = (
    <>
      <div className="px-4 pt-5 pb-4 max-lg:pt-4">
        <Link href={homeHref} className="flex items-center gap-2.5">
          <LogoMark />
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold text-ink-900 leading-tight truncate">{BRAND.name}</div>
            <div className="text-[11px] text-ink-400 leading-tight truncate">{BRAND.tagline}</div>
          </div>
        </Link>
        <div className="mt-4">
          <GlobalSearch />
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 pb-4 space-y-5">
        {visibleNavigation.map((group) => {
          const items = group.items.filter((i) => {
            if (!i.permission) return true;
            const required = Array.isArray(i.permission) ? i.permission : [i.permission];
            return required.some((p) => permissions.includes(p));
          });
          if (items.length === 0) return null;
          const collapsible = COLLAPSIBLE_GROUPS.has(group.label);
          const collapsed = collapsible && collapsedGroups.has(group.label);
          return (
            <div key={group.label}>
              {collapsible ? (
                <button
                  type="button"
                  onClick={() => toggleGroup(group.label)}
                  aria-expanded={!collapsed}
                  className="w-full flex items-center justify-between px-2.5 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-400 hover:text-ink-700"
                >
                  <span>{group.label}</span>
                  {/* A closed group would hide its numbers, so its heading carries the red ones. */}
                  {collapsed && <Badges list={items.flatMap((i) => badges[i.href] ?? []).filter((b) => b.tone === "bg-neg")} />}
                  <ChevronDown className={clsx("ml-1.5 w-3 h-3 transition-transform", collapsed && "-rotate-90")} strokeWidth={2} />
                </button>
              ) : (
                <div className="px-2.5 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-400">
                  {group.label}
                </div>
              )}
              {!collapsed && (
                <div className="space-y-0.5">
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active = isActive(pathname, item.href);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        className={clsx(
                          "relative flex items-center gap-2.5 px-2.5 py-2.5 lg:py-[8px] text-[14px] lg:text-[13px] transition-colors duration-150",
                          active
                            ? "bg-paper-200 text-ink-900 font-medium"
                            : "text-ink-600 hover:bg-paper-200/70 hover:text-ink-900"
                        )}
                      >
                        <Icon className="w-4 h-4 shrink-0" strokeWidth={1.7} />
                        <span className="truncate">{item.label}</span>
                        <Badges list={badges[item.href]} />
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="px-2.5 py-3 border-t border-paper-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {session?.user && (
          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            className="w-full flex items-center gap-2.5 px-1.5 py-2 hover:bg-paper-100 transition-colors"
          >
            <span className="grid place-items-center h-8 w-8 rounded-full bg-ink-900 text-paper-50 text-[12.5px] font-semibold shrink-0">
              {initial}
            </span>
            <span className="min-w-0 flex-1 text-left text-[12.5px] font-medium text-ink-900 truncate">
              {session.user.name}
            </span>
            <MoreVertical className="h-4 w-4 text-ink-400 shrink-0" strokeWidth={1.8} />
          </button>
        )}
      </div>
    </>
  );

  return (
    <>
      <div className="lg:hidden sticky top-0 z-40 flex items-center gap-2 border-b border-paper-200 bg-paper-50 px-2 min-h-12 pt-[env(safe-area-inset-top)]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="app-nav"
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen((o) => !o)}
          className="relative h-11 w-11 grid place-items-center text-ink-900 shrink-0"
        >
          {open ? <X className="w-5 h-5" strokeWidth={1.8} /> : <Menu className="w-5 h-5" strokeWidth={1.8} />}
          {!open && changed > 0 && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-neg" />}
        </button>
        <Link href={homeHref} className="flex items-center gap-2 min-w-0">
          <LogoMark size="sm" />
          <span className="text-[13px] font-semibold text-ink-900 truncate">{BRAND.name}</span>
        </Link>
        {session?.user && (
          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            aria-label="Account"
            className="ml-auto shrink-0 h-9 w-9 grid place-items-center text-ink-600 hover:text-ink-900"
          >
            <MoreVertical className="h-5 w-5" strokeWidth={1.8} />
          </button>
        )}
      </div>

      {open && (
        <button
          type="button"
          className="lg:hidden fixed inset-0 z-40 bg-[#0e0c0a]/45"
          aria-label="Close menu"
          onClick={() => setOpen(false)}
        />
      )}

      <aside
        id="app-nav"
        className={clsx(
          "bg-paper-50 text-ink-800 flex flex-col border-paper-200",
          "max-lg:fixed max-lg:z-50 max-lg:inset-y-0 max-lg:left-0 max-lg:w-[min(100%-3rem,280px)] max-lg:border-r max-lg:pt-[env(safe-area-inset-top)] max-lg:transition-transform max-lg:duration-200",
          open ? "max-lg:translate-x-0" : "max-lg:-translate-x-full",
          "lg:static lg:translate-x-0 lg:w-[248px] lg:shrink-0 lg:h-full lg:border-r"
        )}
      >
        {panel}
      </aside>

      <Modal open={accountOpen} onClose={() => setAccountOpen(false)} title="Account" maxWidth="max-w-sm">
        {session?.user && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <span className="grid place-items-center h-11 w-11 rounded-full bg-ink-900 text-paper-50 text-[16px] font-semibold shrink-0">
                {initial}
              </span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-ink-900 truncate">{session.user.name}</div>
                {email && <div className="text-[12px] text-ink-400 truncate">{email}</div>}
                {role && (
                  <div className="text-[11px] text-ink-400 mt-0.5 capitalize truncate">
                    {role.replace(/_/g, " ").toLowerCase()}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[12.5px] font-medium text-ink-700">Appearance</span>
              <IconThemeToggle />
            </div>

            <button
              type="button"
              onClick={() => signOut({ callbackUrl: "/" })}
              className="w-full text-left text-[12px] font-medium text-ink-600 hover:text-ink-900 border border-paper-300 bg-paper-50 hover:bg-paper-100 px-3 py-2.5 transition-colors"
            >
              Sign out
            </button>
          </div>
        )}
      </Modal>
    </>
  );
}
