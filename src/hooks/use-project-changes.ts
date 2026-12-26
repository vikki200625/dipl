"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import { SEEN_CHANGED } from "@/hooks/use-received-material";

/** How many projects changed since this user last looked at the projects list. Kept current like the other menu badges. */
export function useChangedProjects(enabled: boolean): number {
  const pathname = usePathname();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    // Opening the list asks twice, before and after marking it seen; only the last answer counts.
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      apiFetch("/api/projects/changes")
        .then((j) => {
          if (mine === latest && j.success) setCount(j.data.projects);
        })
        .catch(() => {});
    };
    load();
    window.addEventListener("focus", load);
    window.addEventListener(SEEN_CHANGED, load);
    return () => {
      latest = -1;
      window.removeEventListener("focus", load);
      window.removeEventListener(SEEN_CHANGED, load);
    };
  }, [enabled, pathname]);

  return count;
}

/** Call when the projects list is on screen: the menu number goes, the numbers on the cards stay. */
export function markProjectListSeen() {
  apiPatch("/api/projects/changes", {})
    .then(() => window.dispatchEvent(new Event(SEEN_CHANGED)))
    .catch(() => {});
}
