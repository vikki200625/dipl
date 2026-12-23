"use client";

import { useMemo, useState } from "react";
import { Check, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { matchesSearch } from "@/lib/search";

export interface GodownItem {
  _id: string;
  productId: string;
  name: string;
  unit: string;
  size?: string;
  make?: string;
  modelNo?: string;
  category?: string;
  subCategory?: string;
  available: number;
}

/** The SKU list to pick from, with what is in the godown now. Prices are left out on purpose. */
export function GodownItemList({
  items,
  pickedIds,
  onAdd,
  onRemove,
}: {
  items: GodownItem[];
  pickedIds: Set<string>;
  onAdd: (item: GodownItem) => void;
  onRemove: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [withEmpty, setWithEmpty] = useState(false);

  const categories = useMemo(() => [...new Set(items.map((i) => i.category ?? "").filter(Boolean))].sort(), [items]);
  const shown = useMemo(
    () =>
      items
        .filter(
          (i) =>
            (withEmpty || i.available > 0) &&
            (!category || i.category === category) &&
            matchesSearch([i.name, i.productId, i.size, i.make, i.modelNo, i.category, i.subCategory], search)
        )
        .sort((a, b) => a.productId.localeCompare(b.productId, undefined, { numeric: true })),
    [items, search, category, withEmpty]
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Filter by SKU, name, size or make…"
            aria-label="Filter godown items"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="field !pl-8"
          />
        </div>
        <select
          aria-label="Category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="field sm:!w-48"
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-500">
        <span className="tnum">
          {shown.length} item{shown.length === 1 ? "" : "s"}
        </span>
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            checked={withEmpty}
            onChange={(e) => setWithEmpty(e.target.checked)}
            className="h-3.5 w-3.5 accent-ink-900"
          />
          Show out of stock too
        </label>
      </div>

      <div className="max-h-80 overflow-auto border border-paper-200">
        <table className="w-full">
          <thead className="sticky top-0 z-[1] bg-paper-100">
            <tr>
              <th className="th hidden sm:table-cell">SKU</th>
              <th className="th">Name</th>
              <th className="th hidden sm:table-cell">Size</th>
              <th className="th hidden sm:table-cell">Make / model</th>
              <th className="th text-right">In godown</th>
              <th className="th" aria-label="Add" />
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-8 text-center text-[12.5px] text-ink-400">
                  Nothing found. Items on this project&apos;s BOQ are picked from the search above.
                </td>
              </tr>
            )}
            {shown.map((i) => {
              const picked = pickedIds.has(i._id);
              const makeModel = [i.make, i.modelNo].filter(Boolean).join(" · ");
              return (
                <tr key={i._id} className={picked ? "bg-pos/5" : "hover:bg-paper-100/80"}>
                  <td className="td hidden whitespace-nowrap font-mono !text-[11.5px] text-ink-500 sm:table-cell">{i.productId}</td>
                  <td className="td">
                    <div className="text-[13px] font-medium text-ink-900">{i.name}</div>
                    <div className="font-mono text-[11px] text-ink-500 sm:hidden">{i.productId}</div>
                    <div className="text-[11px] text-ink-400">{[i.category, i.subCategory].filter(Boolean).join(" · ")}</div>
                    <div className="text-[11.5px] text-ink-500 sm:hidden">{[i.size, makeModel].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className="td hidden !text-[12.5px] sm:table-cell">{i.size || "—"}</td>
                  <td className="td hidden !text-[12.5px] text-ink-500 sm:table-cell">{makeModel || "—"}</td>
                  <td className="tdn whitespace-nowrap align-top !text-[12.5px]">
                    {i.available > 0 ? `${i.available} ${i.unit}` : <span className="text-neg">Out of stock</span>}
                  </td>
                  <td className="td !pl-0 text-right">
                    <Button
                      variant={picked ? "ghost" : "secondary"}
                      size="sm"
                      aria-label={`${picked ? "Remove" : "Add"} ${i.name} ${i.productId}`}
                      onClick={() => (picked ? onRemove(i._id) : onAdd(i))}
                    >
                      {picked ? <Check className="h-3.5 w-3.5 text-pos" /> : <Plus className="h-3.5 w-3.5" />}
                      <span className="hidden sm:inline">{picked ? "Added" : "Add"}</span>
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
