"use client";

import { useState } from "react";
import { qty } from "@/lib/format";
import type { BillLine } from "@/lib/delivery-bill";

interface OrderItem {
  material?: string;
  name: string;
  size?: string;
}

/**
 * Bill lines that need a person: ones not tied to an item on this order, and ones matched by judgement.
 * Picking the item links the line, and the choice is remembered for this supplier when the bill is saved.
 */
export function BillLineMatches({
  lines,
  order,
  onPick,
  disabled,
}: {
  lines: BillLine[];
  order: OrderItem[];
  onPick: (index: number, material: string) => void;
  disabled?: boolean;
}) {
  const [openedFor, setOpenedFor] = useState<Set<number>>(new Set());
  const items = [...new Map(order.filter((o) => o.material).map((o) => [o.material!, o])).values()];
  const onOrder = new Set(items.map((o) => o.material));
  const rows = lines
    .map((l, index) => ({ l, index, linked: !!l.productId && onOrder.has(l.productId) }))
    // A line stays listed after it is picked, so a wrong pick can be changed.
    .filter((r) => !r.linked || ["ai", "model", "fuzzy"].includes(r.l.matchKind ?? "") || openedFor.has(r.index));
  if (!rows.length) return null;
  const unlinked = rows.filter((r) => !r.linked).length;

  return (
    <div className="rounded-lg border border-paper-200 p-3">
      <p className="text-[12.5px] font-medium text-ink-900">Check these bill items</p>
      <p className="mb-2 text-[12px] text-ink-500">
        {unlinked > 0
          ? `${unlinked} not linked to this order. Pick the item each one is, or leave it out and it will not be saved.`
          : "These were matched automatically. Change any that are wrong."}
      </p>
      <ul className="space-y-2">
        {rows.map(({ l, index, linked }) => (
          <li key={index} className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-2 sm:gap-3">
            <div className="text-[12.5px] text-ink-700">
              {l.description} <span className="tnum text-ink-400">× {qty(l.quantity)}</span>
              {!linked && l.productId && l.matchedName && <div className="text-[11.5px] text-warn">In inventory as {l.matchedName}, but not on this order</div>}
            </div>
            <select
              aria-label={`Item on this order for ${l.description ?? "bill line"}`}
              className="field !py-1.5 !text-[13px]"
              disabled={disabled}
              value={linked ? l.productId : ""}
              onChange={(e) => {
                setOpenedFor((prev) => new Set(prev).add(index));
                onPick(index, e.target.value);
              }}
            >
              <option value="">Not on this order (leave out)</option>
              {items.map((o) => (
                <option key={o.material} value={o.material}>
                  {o.name}
                  {o.size ? ` · ${o.size}` : ""}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
    </div>
  );
}
