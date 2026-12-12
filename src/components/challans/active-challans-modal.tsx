"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { Search } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { daysSince, inr } from "@/lib/format";
import { ChallanMaterialsModal, type ActiveChallan } from "@/components/challans/challan-materials-modal";

/**
 * Compact list of every challan with material still in transit. Mount this
 * only while open (e.g. `{open && <ActiveChallansModal .../>}`) so it fetches
 * fresh every time it's shown. Clicking a challan number or project name opens
 * its full material list in a second, bigger modal.
 */
export function ActiveChallansModal({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<ActiveChallan[] | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ActiveChallan | null>(null);

  useEffect(() => {
    apiFetch("/api/challans/active").then((j) => (j.success ? setList(j.data) : setError(j.error?.message ?? "Could not load active challans.")));
  }, []);

  const q = search.trim().toLowerCase();
  const shown = (list ?? []).filter(
    (c) =>
      !q ||
      c.challanNo.toLowerCase().startsWith(q) ||
      c.project.name.toLowerCase().startsWith(q) ||
      c.lines.some((l) => (l.material?.name ?? l.productId).toLowerCase().startsWith(q))
  );
  const hasPending = (list ?? []).some((c) => c.pending);

  return (
    <>
      <Modal open onClose={onClose} title="Active challans" maxWidth="max-w-4xl">
        <div className="space-y-4">
          <p className="text-[13px] text-ink-500 -mt-1.5">
            {hasPending ? "Challans in transit and raised requirements still to be dispatched." : "Tap a challan to see its materials."}
          </p>

          <div className="relative w-full">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              placeholder="Search challan, project or material…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="field !pl-10 !py-2.5 text-[14px]"
            />
          </div>

          {error ? (
            <p className="text-[13px] text-neg">{error}</p>
          ) : !list ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-11 animate-pulse bg-paper-100" />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <div className="text-center text-[13px] text-ink-400 py-8">
              {list.length === 0 ? "Nothing in transit and no requirements pending right now." : "No challan matches that search."}
            </div>
          ) : (
            <div className="border border-paper-200 divide-y divide-paper-200 max-h-[68vh] overflow-y-auto">
              {shown.map((c) => {
                const age = daysSince(c.createdAt);
                return (
                  <button
                    key={c._id}
                    type="button"
                    onClick={() => setSelected(c)}
                    className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3.5 text-left hover:bg-paper-100 transition-colors"
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      {c.pending ? (
                        <Chip tone="amber">Requested</Chip>
                      ) : (
                        <span className="font-mono text-[15px] font-semibold text-ink-900 shrink-0">{c.challanNo}</span>
                      )}
                      <span className="text-[14.5px] font-medium text-ink-800 truncate">{c.project.name}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className={clsx("text-[12px] tnum", age >= 3 ? "text-neg font-medium" : "text-ink-400")}
                        title={`${c.pending ? "Raised" : "Created"} ${age === 0 ? "today" : `${age} day${age === 1 ? "" : "s"} ago`}`}
                      >
                        {age === 0 ? "today" : `${age}d old`}
                      </span>
                      {c.pending ? (
                        <Chip tone="amber">{c.lines.length} to send</Chip>
                      ) : (
                        <Chip tone="blue">
                          {c.inTransit}/{c.lines.length}
                        </Chip>
                      )}
                      <span className="text-[14px] font-semibold text-ink-900 tnum">{inr(c.value)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </Modal>
      {selected && <ChallanMaterialsModal key={selected._id} challan={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
