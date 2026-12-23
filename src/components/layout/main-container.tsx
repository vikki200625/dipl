"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import type { ReactNode } from "react";
import { canOpenPage, getHomeHref } from "@/config/navigation";
import { EmptyState } from "@/components/ui/empty-state";

const FULL_BLEED = new Set(["/app", "/whatsapp"]);

/** Lays out the page, or says so plainly when this person's role can't open it. */
export function MainContainer({
  role: initialRole,
  permissions: initialPermissions,
  children,
}: {
  /** From the server, so the first paint is already right; the live session takes over once loaded. */
  role: string;
  permissions: string[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const role = session?.user?.role ?? initialRole;
  const permissions = session?.user?.permissions ?? initialPermissions;
  const allowed = canOpenPage(pathname, role, permissions);

  if (allowed && FULL_BLEED.has(pathname)) {
    return <div className="relative h-[calc(100dvh-3rem)] lg:h-dvh">{children}</div>;
  }
  const home = getHomeHref(role, permissions);
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8 lg:py-10">
      {allowed ? (
        children
      ) : (
        <div className="card">
          <EmptyState
            title="You don't have access to this page"
            description="Ask an administrator if you need it."
            action={
              canOpenPage(home, role, permissions) ? (
                <Link href={home} className="btn-ghost">
                  Go to your home page
                </Link>
              ) : undefined
            }
          />
        </div>
      )}
    </div>
  );
}
