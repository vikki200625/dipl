import type { ProjectEconomics } from "@/server/services/project-economics";

type VisibleEconomics = Partial<Omit<ProjectEconomics, "boq">> & { boq: Pick<ProjectEconomics["boq"], "lines"> };

interface Viewer {
  role: string;
}

/** Contract value, revenue and margin are the office's: a Project Manager sees costs and quantities only. */
export const seesProjectMoney = (user: Viewer) => user.role !== "PROJECT_MANAGER";

const without = <T extends object>(source: T, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(source).filter(([k]) => !keys.includes(k)));

/** A project as this person may see it. */
export function presentProject<T extends object>(user: Viewer, project: T): Record<string, unknown> {
  if (seesProjectMoney(user)) return project as Record<string, unknown>;
  const visible = without(project, ["budget", "customerGst"]);
  const { customer } = visible;
  if (customer && typeof customer === "object" && "gst" in customer) visible.customer = without(customer, ["gst"]);
  return visible;
}

/** The BOQ as this person may see it: a Project Manager gets the items and quantities, never the rates. */
export function presentBoq<T extends object>(user: Viewer, lines: T[]) {
  return seesProjectMoney(user) ? lines : lines.map((l) => without(l, ["supplyRate", "installRate"]));
}

/** A project's figures as this person may see them. */
export function presentEconomics(user: Viewer, economics: ProjectEconomics): VisibleEconomics {
  if (seesProjectMoney(user)) return economics;
  // Every BOQ amount goes too: the rates can be worked back from a total, an allowance or a variance.
  return { ...without(economics, ["contractValue", "earned", "contribution", "margin"]), boq: { lines: economics.boq.lines } };
}
