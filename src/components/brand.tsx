"use client";

import { useSyncExternalStore } from "react";
import { clsx } from "clsx";
import { Moon, Sun } from "lucide-react";

export function LogoMark({ size = "md" }: { size?: "sm" | "md" }) {
  return (
    // Always on white: the reel's black hose would disappear on the dark theme.
    <span className={clsx("grid place-items-center bg-white shrink-0", size === "sm" ? "h-9 w-9 p-0.5" : "h-11 w-11 p-0.5")}>
      {/* The brand name is always written next to it, so the picture itself stays silent. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/dipl-mark.svg" alt="" className="h-full w-full" />
    </span>
  );
}

type Theme = "light" | "dark";

function subscribeTheme(cb: () => void) {
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => obs.disconnect();
}

function useTheme() {
  const theme = useSyncExternalStore<Theme | null>(
    subscribeTheme,
    () => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
    () => null
  );

  function apply(next: Theme) {
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem("dipl-theme", next);
    } catch {}
  }

  return { theme, apply };
}

/** Sun / moon icon toggle — used inside the account dialog. */
export function IconThemeToggle() {
  const { theme, apply } = useTheme();

  return (
    <div className="inline-flex gap-0.5 bg-paper-100 border border-paper-200 p-0.5" role="group" aria-label="Colour theme">
      {([
        { t: "light" as const, icon: Sun, label: "Light" },
        { t: "dark" as const, icon: Moon, label: "Dark" },
      ]).map(({ t, icon: Icon, label }) => {
        const on = t === "dark" ? theme === "dark" : theme !== "dark";
        return (
          <button
            key={t}
            type="button"
            onClick={() => apply(t)}
            aria-pressed={on}
            aria-label={`${label} theme`}
            title={`${label} theme`}
            className={clsx(
              "grid place-items-center h-8 w-9 transition-colors",
              on ? "bg-paper-50 text-ink-900 shadow-card" : "text-ink-400 hover:text-ink-800"
            )}
          >
            <Icon className="h-4 w-4" strokeWidth={1.8} />
          </button>
        );
      })}
    </div>
  );
}

export function ThemeToggle() {
  const { theme, apply } = useTheme();

  return (
    <div
      className="grid grid-cols-2 gap-0.5 bg-paper-100 border border-paper-200 p-0.5"
      role="group"
      aria-label="Colour theme"
    >
      {(["light", "dark"] as const).map((t) => {
        const on = t === "dark" ? theme === "dark" : theme !== "dark";
        return (
          <button
            key={t}
            type="button"
            onClick={() => apply(t)}
            aria-pressed={on}
            className={clsx(
              "px-2 py-1.5 text-[11.5px] font-medium capitalize transition-colors",
              on ? "bg-paper-50 text-ink-900 shadow-card" : "text-ink-400 hover:text-ink-800"
            )}
          >
            {t}
          </button>
        );
      })}
    </div>
  );
}
