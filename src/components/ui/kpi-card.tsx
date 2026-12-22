import Link from "next/link";
import { clsx } from "clsx";
import type { LucideIcon } from "lucide-react";
import { useCountUp } from "@/hooks/use-count-up";

interface KpiCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  icon?: LucideIcon;
  tone?: "default" | "pos" | "neg" | "warn";
  trend?: { value: number; label: string };
  className?: string;
  /** Staggered entrance animation with a count-up on numeric values. */
  animate?: boolean;
  index?: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  /** Makes the card tappable: opens something (onClick) or goes to a page (href). */
  onClick?: () => void;
  href?: string;
}

const toneCls = {
  default: "text-ink-900",
  pos: "text-pos",
  neg: "text-neg",
  warn: "text-warn",
};

export function KpiCard({
  title,
  value,
  subtitle,
  icon: Icon,
  tone = "default",
  trend,
  className,
  animate = false,
  index = 0,
  decimals = 0,
  prefix,
  suffix,
  onClick,
  href,
}: KpiCardProps) {
  const numeric = typeof value === "number" ? value : 0;
  const counted = useCountUp(numeric);
  const shown =
    animate && typeof value === "number"
      ? decimals > 0
        ? counted.toFixed(decimals)
        : Math.round(counted).toLocaleString("en-IN")
      : value;

  const tappable = !!onClick || !!href;
  const cls = clsx(
    "card-pad block text-left",
    // Buttons centre their content vertically; keep tappable cards top-aligned like the rest.
    onClick && "flex flex-col justify-start",
    animate && "ceo-rise ceo-hover ceo-shine",
    tappable && "w-full cursor-pointer transition-colors hover:bg-paper-100/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink-900",
    className
  );
  const style = animate ? { animationDelay: `${index * 60}ms` } : undefined;
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="label">{title}</div>
        {Icon && (
          <span className="ceo-icon-lift inline-flex">
            <Icon className="h-4 w-4 text-ink-400 shrink-0" strokeWidth={1.7} />
          </span>
        )}
      </div>
      <div className={clsx("mt-2 font-serif text-[22px] sm:text-[30px] leading-none tnum", toneCls[tone])}>
        {prefix}
        {shown}
        {suffix}
      </div>
      {subtitle && <div className="mt-2 text-[12px] text-ink-500 leading-snug">{subtitle}</div>}
      {trend && (
        <div className="mt-2 flex items-center gap-1 text-[12px]">
          <span className={clsx("font-semibold tnum", trend.value >= 0 ? "text-pos" : "text-neg")}>
            {trend.value >= 0 ? "+" : ""}
            {trend.value}%
          </span>
          <span className="text-ink-400">{trend.label}</span>
        </div>
      )}
      {animate && <div className="ceo-accent" style={{ animationDelay: `${index * 60 + 300}ms` }} />}
    </>
  );
  if (href)
    return (
      <Link href={href} className={cls} style={style}>
        {body}
      </Link>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={cls} style={style}>
        {body}
      </button>
    );
  return (
    <div className={cls} style={style}>
      {body}
    </div>
  );
}
