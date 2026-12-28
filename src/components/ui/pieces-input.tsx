"use client";

import clsx from "clsx";

/** Hand-typed count of pipe lengths, shown beside the metres. Never filled in or worked out for the user. */
export function PiecesInput({
  name,
  value,
  onChange,
  disabled,
  className,
}: {
  /** The material, for screen readers. */
  name: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <input
        type="number"
        min={0}
        step={1}
        inputMode="numeric"
        placeholder="0"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`Pieces of ${name}`}
        className={clsx("field !px-2 text-right", className ?? "!w-20")}
      />
      <span className="w-7 text-left text-[12px] text-ink-500">pc</span>
    </span>
  );
}
