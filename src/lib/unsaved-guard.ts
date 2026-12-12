"use client";

/**
 * Tiny bridge between a page with unsaved work and the app's navigation entry
 * points. A page registers a guard; anything that navigates asks the guard
 * first and only navigates itself when the guard didn't intercept.
 */
type NavigationGuard = (href: string) => void;

let guard: NavigationGuard | null = null;

export function setNavigationGuard(fn: NavigationGuard | null) {
  guard = fn;
}

/** Returns true when a page intercepted the navigation (it will navigate later). */
export function requestGuardedNavigation(href: string): boolean {
  if (!guard) return false;
  guard(href);
  return true;
}
