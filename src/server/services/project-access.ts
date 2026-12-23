import type { ProjectEconomics } from "@/server/services/project-economics";

type VisibleEconomics = Partial<Omit<ProjectEconomics, "boq">> & { boq: Pick<ProjectEconomics["boq"], "lines"> };

interface Viewer {
  role: string;
}

/** No money of any kind goes to a Project Manager: they work in items, quantities and dates. */
export const seesMoney = (user: Viewer) => user.role !== "PROJECT_MANAGER";

/** A field is money when any word of its name is one of these: rateExact, priceBands, totalValue, supplyRate… */
const MONEY_WORDS = new Set([
  "rate", "rates", "price", "prices", "value", "values", "cost", "amount", "amounts", "budget", "earned", "revenue",
  "margin", "contribution", "profit", "mrp", "gst", "taxable", "bands", "breakdown",
]);
const isMoneyField = (key: string) => key.split(/(?=[A-Z])|_/).some((word) => MONEY_WORDS.has(word.toLowerCase()));

function withoutMoney(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(withoutMoney);
  if (data === null || typeof data !== "object") return data;
  return Object.fromEntries(Object.entries(data).filter(([k]) => !isMoneyField(k)).map(([k, v]) => [k, withoutMoney(v)]));
}

/** Data as this person may see it. Every response a Project Manager can get goes through here. */
export function presentFor<T>(user: Viewer, data: T): T {
  // Through JSON first, so ids, dates and database documents are plain values by the time fields are dropped.
  return seesMoney(user) ? data : (withoutMoney(JSON.parse(JSON.stringify(data))) as T);
}

/** A project's figures as this person may see them. */
export function presentEconomics(user: Viewer, economics: ProjectEconomics): VisibleEconomics {
  if (seesMoney(user)) return economics;
  // Listed one by one: names like atSite, labour and materialConsumed are amounts too, and nothing in them says so.
  const { id, code, name, status, location, progress, boq } = economics;
  return { id, code, name, status, location, progress, boq: { lines: boq.lines } };
}
