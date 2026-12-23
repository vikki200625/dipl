import { ALL_PERMISSIONS } from "@/config/permissions";

/** The signed-in person making the change. */
export interface Actor {
  id: string;
  role: string;
  permissions: string[];
}

interface RoleLike {
  code: string;
  permissions?: string[];
}

const KNOWN = new Set<string>(ALL_PERMISSIONS);

/**
 * Nobody may hand out, edit or take over access they don't hold themselves: a role is within
 * reach only if every permission it carries is one the actor has. Admin accounts and the
 * Admin role can be touched by Admins alone. Old permissions that no longer exist grant nothing and are ignored.
 */
export function canManageRole(actor: Actor, role: RoleLike): boolean {
  if (actor.role === "ADMIN") return true;
  return role.code !== "ADMIN" && (role.permissions ?? []).every((p) => !KNOWN.has(p) || actor.permissions.includes(p));
}

/** Why this permission list can't be saved, or null when it can. `current` is empty for a new role. */
export function permissionChangeError(actor: Actor, role: RoleLike, next: unknown): string | null {
  if (!Array.isArray(next) || next.some((p) => typeof p !== "string")) return "Permissions must be a list";
  const current = role.permissions ?? [];
  const added = (next as string[]).filter((p) => !current.includes(p));
  const removed = current.filter((p) => !next.includes(p));
  if (added.length === 0 && removed.length === 0) return null;

  const unknown = added.find((p) => !KNOWN.has(p));
  if (unknown) return `Unknown permission: ${unknown}`;
  // Admin must always keep full access, or everyone could be locked out of this page.
  if (role.code === "ADMIN") return removed.some((p) => KNOWN.has(p)) ? "The Admin role always keeps every permission" : null;
  if (role.code === actor.role) return "You can't change the permissions of your own role";
  if (actor.role === "ADMIN") return null;
  const beyond = added.find((p) => !actor.permissions.includes(p));
  return beyond ? `You can't grant a permission you don't have: ${beyond}` : null;
}
