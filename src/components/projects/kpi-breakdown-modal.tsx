"use client";

import Link from "next/link";
import { Modal } from "@/components/ui/modal";
import { inrPaise, inrShort } from "@/lib/format";
import type { ProjectEconomics } from "@/server/services/project-economics";

export type BreakdownKey = "contractValue" | "earned" | "atSite";

function contractMath(p: ProjectEconomics) {
  if (p.boq.lines > 0) return `BOQ: supply ${inrPaise(p.boq.supply)} + install ${inrPaise(p.boq.install)}`;
  return p.contractValue > 0 ? "Contract value entered on the project (no BOQ)" : "No BOQ or contract value entered";
}

function atSiteMath(p: ProjectEconomics) {
  // More used or returned than was sent leaves nothing at site, not a minus: the sum doesn't apply there.
  if (Math.abs(p.materialAllocated - p.materialConsumed - p.materialReturned - p.atSite) > 0.01)
    return "Value of the stock still at site";
  return `Allocated ${inrPaise(p.materialAllocated)} − consumed ${inrPaise(p.materialConsumed)} − returned ${inrPaise(p.materialReturned)}`;
}

const VIEWS: Record<BreakdownKey, { title: string; intro: string; math: (p: ProjectEconomics) => string; none: string }> = {
  contractValue: {
    title: "Total contract value",
    intro: "Every project's contract value added up. Where a project has a BOQ, its BOQ total is used.",
    math: contractMath,
    none: "no contract value",
  },
  earned: {
    title: "Revenue earned to date",
    intro: "Each project's contract value × its completion %, added up.",
    math: (p) => `${inrPaise(p.contractValue)} × ${p.progress}% complete`,
    none: "nothing earned yet",
  },
  atSite: {
    title: "Material at site",
    intro: "Material sent to each project, less what was consumed or returned, at its purchase rate.",
    math: atSiteMath,
    none: "no material at site",
  },
};

/** How a total on the Projects page is made up, project by project, biggest first. */
export function KpiBreakdownModal({
  view,
  projects,
  total,
  onClose,
}: {
  view: BreakdownKey | null;
  projects: ProjectEconomics[];
  total: number;
  onClose: () => void;
}) {
  if (!view) return null;
  const { title, intro, math, none } = VIEWS[view];
  const rows = [...projects].sort((a, b) => b[view] - a[view] || b.contractValue - a.contractValue);
  const empty = rows.filter((p) => p[view] === 0).length;

  return (
    <Modal open onClose={onClose} title={title} maxWidth="max-w-xl">
      <p className="text-[12.5px] text-ink-500">{intro}</p>
      <ul className="mt-3 divide-y divide-paper-200">
        {rows.map((p) => {
          const share = total > 0 ? (p[view] / total) * 100 : 0;
          return (
            <li key={p.id} className="flex items-start justify-between gap-4 py-3">
              <div className="min-w-0">
                <Link href={`/projects/${p.id}`} className="text-[13.5px] font-medium text-ink-900 hover:underline">
                  {p.name}
                </Link>
                <div className="tnum mt-0.5 text-[11.5px] leading-snug text-ink-500">{math(p)}</div>
              </div>
              <div className="shrink-0 text-right">
                <div className="tnum text-[13.5px] font-semibold text-ink-900">{inrPaise(p[view])}</div>
                {share > 0 && <div className="tnum mt-0.5 text-[11.5px] text-ink-500">{share.toFixed(1)}%</div>}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex items-baseline justify-between gap-4 border-t border-ink-900 pt-3">
        <span className="text-[13.5px] font-semibold text-ink-900">
          Total of {rows.length} {rows.length === 1 ? "project" : "projects"}
          {empty > 0 && <span className="block text-[11.5px] font-normal text-ink-500">{empty} with {none}</span>}
        </span>
        <span className="text-right">
          <span className="tnum block text-[15px] font-semibold text-ink-900">{inrPaise(total)}</span>
          {total >= 1000 && <span className="tnum block text-[11.5px] text-ink-500">shown as {inrShort(total)}</span>}
        </span>
      </div>
    </Modal>
  );
}
