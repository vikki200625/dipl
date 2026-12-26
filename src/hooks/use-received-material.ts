"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import type { ReceivedProject } from "@/server/services/received-material";

/** Fired when this user has seen something, so every number on screen is read again. */
export const SEEN_CHANGED = "project-seen-changed";

/** Projects with material received since this user last opened them. Kept current like the other menu badges. */
export function useReceivedMaterial(enabled = true): ReceivedProject[] {
  const pathname = usePathname();
  const [projects, setProjects] = useState<ReceivedProject[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () =>
      apiFetch("/api/projects/received-material")
        .then((j) => {
          if (live && j.success) setProjects(j.data);
        })
        .catch(() => {});
    load();
    window.addEventListener("focus", load);
    window.addEventListener(SEEN_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
      window.removeEventListener(SEEN_CHANGED, load);
    };
  }, [enabled, pathname]);

  return projects;
}

/** Call when a project has been opened: its notifications go away for this user. */
export function markReceivedMaterialSeen(projectId: string) {
  apiPatch("/api/projects/received-material", { project: projectId })
    .then(() => window.dispatchEvent(new Event(SEEN_CHANGED)))
    .catch(() => {});
}
