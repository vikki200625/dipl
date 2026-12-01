"use client";

import { clsx } from "clsx";
import { type ReactNode } from "react";
import { useReveal } from "@/hooks/use-reveal";

/** Fades and lifts its children into view the first time they enter the viewport. */
export function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const { ref, visible } = useReveal<HTMLDivElement>();
  return (
    <div
      ref={ref}
      className={clsx("ceo-reveal", visible && "is-visible", className)}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}
