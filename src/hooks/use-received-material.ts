"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import type { ReceivedProject } from "@/server/services/received-material";

const CHANGED = "received-material-changed";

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
    window.addEventListener(CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
      window.removeEventListener(CHANGED, load);
    };
  }, [enabled, pathname]);

  return projects;
}

/** Call when a project has been opened: its notification goes away for this user. */
export function markReceivedMaterialSeen(projectId: string) {
  apiPatch("/api/projects/received-material", { project: projectId })
    .then(() => window.dispatchEvent(new Event(CHANGED)))
    .catch(() => {});
}
