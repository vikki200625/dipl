"use client";

import { useSession } from "next-auth/react";
import type { Permission } from "@/config/permissions";

export function usePermission(permission: Permission): boolean {
  const { data: session } = useSession();
  if (!session?.user?.permissions) return false;
  return session.user.permissions.includes(permission);
}

export function usePermissions(): string[] {
  const { data: session } = useSession();
  return (session?.user?.permissions as string[]) || [];
}

export function useUserRole(): string | null {
  const { data: session } = useSession();
  return (session?.user?.role as string) || null;
}

export function useUserId(): string {
  const { data: session } = useSession();
  return (session?.user as { id?: string } | undefined)?.id ?? "";
}

/** Project ids this user is scoped to. Only meaningful for PROJECT_MANAGER. */
export function useAssignedProjects(): string[] {
  const { data: session } = useSession();
  return (session?.user?.assignedProjects as string[]) || [];
}
