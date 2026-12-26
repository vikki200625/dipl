import { typeConflict } from "./item-type";

/**
 * Finding catalogue items that resemble a bill line: word overlap weighted by how rare a word is,
 * plus pipe sizes compared in one unit (1¼" = 32 MM = 32 NB). Used to shortlist items for the AI,
 * to show the closest items when nothing matches, and to refuse a match whose size is wrong.
 */
export interface CatalogueItem {
  _id: string;
  sku: string;
  name: string;
  size?: string;
  make?: string;
  modelNo?: string;
  unit?: string;
  itemModel: "Product" | "Material";
}

export const itemText = (i: CatalogueItem) => [i.name, i.size, i.make, i.modelNo].filter(Boolean).join(" ");

export const normText = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Nominal pipe sizes: inches → mm. */
const INCH_MM: Record<string, number> = {
  "0.25": 8, "0.375": 10, "0.5": 15, "0.75": 20, "1": 25, "1.25": 32, "1.5": 40, "2": 50, "2.5": 65, "3": 80, "4": 100, "5": 125, "6": 150, "8": 200, "10": 250, "12": 300,
};

const TERM = String.raw`(\d+\s+\d/\d|\d+-\d/\d|\d/\d|\d+(?:\.\d+)?)\s*(MM|NB|DN|INCH(?:ES)?|"|''|”)?`;
const GROUP = new RegExp(String.raw`(?<![A-Z0-9./#])${TERM}(?:\s*[X×*]\s*${TERM})?(?:\s*[X×*]\s*${TERM})?(?![A-Z0-9/])`, "g");

const toNumber = (t: string) => t.split(/[\s-]+/).reduce((s, p) => s + (p.includes("/") ? Number(p.split("/")[0]) / Number(p.split("/")[1]) : Number(p)), 0);

/** Every pipe size stated in the text, in mm. */
export function sizesOf(text: string): Set<number> {
  const s = text.toUpperCase().replace(/¼/g, " 1/4").replace(/½/g, " 1/2").replace(/¾/g, " 3/4").replace(/(?<=\d)O+/g, (o) => "0".repeat(o.length)) // scans print 100 as 1OO
    .replace(/(\d)(BSPT?|NPT|SCH|THK|OD|ID)\b/g, "$1 $2"); // "25X15BSP" is 25 x 15 with a BSP thread
  const out = new Set<number>();
  for (const m of s.matchAll(GROUP)) {
    const terms = [[m[1], m[2]], [m[3], m[4]], [m[5], m[6]]].filter((t) => t[0]) as [string, string | undefined][];
    const anyUnit = terms.map((t) => t[1]).find(Boolean);
    // A lone number with no unit ("3000", "SCH 40") is not a size.
    if (terms.length === 1 && !anyUnit && !terms[0][0].includes("/")) continue;
    for (const [t, own] of terms) {
      const n = toNumber(t);
      const unit = own ?? (t.includes("/") ? '"' : anyUnit);
      const metric = unit ? /MM|NB|DN/.test(unit) : n > 12;
      out.add(metric ? n : INCH_MM[String(n)] ?? Math.round(n * 25.4));
    }
  }
  return out;
}

/** Weights, volumes and power, which must agree when both sides state one ("6 KG" is never "4 KG"). */
function measuresOf(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of s.toUpperCase().matchAll(/(\d+(?:\.\d+)?)\s*(KGS?|LTRS?|LITRES?|L|HP)\b/g)) out.add(`${Number(m[1])}${m[2][0]}`);
  return out;
}

const same = <T>(a: Set<T>, b: Set<T>) => a.size === b.size && [...a].every((x) => b.has(x));

/** True when both state a size and it is the same one. */
export const sameSize = (a: string, b: string) => sizesOf(a).size > 0 && same(sizesOf(a), sizesOf(b));

/** Metals stated in a text. CI is left out: scans print G.I. as C.I. */
function metalsOf(s: string): Set<string> {
  const t = ` ${s.toUpperCase().replace(/\b([A-Z])\s*\.\s*(?=[A-Z]\b)/g, "$1").replace(/C[\s-]PVC/g, "CPVC").replace(/[^A-Z0-9]+/g, " ")} `;
  return new Set(["MS", "GI", "SS", "CPVC", "UPVC"].filter((m) => t.includes(` ${m} `)));
}

/** "MS flange" is never "GI flange". The item's make column counts only when its name states no metal. */
export function metalConflict(description: string, item: CatalogueItem): boolean {
  const want = metalsOf(description);
  const own = metalsOf(item.name).size ? metalsOf(item.name) : metalsOf(item.make ?? "");
  return want.size > 0 && own.size > 0 && ![...want].some((m) => own.has(m));
}

/** Same product entered twice in the inventory under two codes. */
export const twinKey = (i: CatalogueItem) => [i.name, i.size ?? ""].map((t) => normText(t).replace(/ /g, "")).join("|");

/** True when both state a size (or weight) and they are different. */
export function sizeConflict(a: string, b: string): boolean {
  const [sa, sb] = [sizesOf(a), sizesOf(b)];
  if (sa.size && sb.size && !same(sa, sb)) return true;
  const [ma, mb] = [measuresOf(a), measuresOf(b)];
  return ma.size > 0 && mb.size > 0 && ![...ma].some((m) => mb.has(m));
}

const STOP = new Set(["THE", "AND", "OF", "WITH", "FOR", "TO", "IN", "ON", "A", "AN", "X", "MM", "NB", "INCH", "TYPE", "MAKE", "SUPPLY", "SIZE"]);

function wordsOf(s: string): Set<string> {
  // "G. I." and "G.I" → "GI", so abbreviations compare whatever the dots.
  const joined = s.toUpperCase().replace(/\b([A-Z])\s*[./]\s*(?=[A-Z]\b)/g, "$1");
  return new Set(
    normText(joined)
      .split(" ")
      .filter((t) => t.length > 1 && !/^\d+(MM|NB)?$/.test(t) && !STOP.has(t))
      .map((t) => (t.length > 3 ? t.replace(/S$/, "") : t))
  );
}

/** Rank the catalogue against descriptions; build once per bill. */
export function buildRanker(items: CatalogueItem[]) {
  const docs = items.map((item) => ({ item, words: wordsOf(itemText(item)), sizes: sizesOf(itemText(item)) }));
  const df = new Map<string, number>();
  for (const d of docs) for (const w of d.words) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log(1 + docs.length / (1 + (df.get(w) ?? 0)));
  const weight = (ws: Iterable<string>) => [...ws].reduce((s, w) => s + idf(w), 0);

  return (description: string, limit: number, minScore = 0.2): CatalogueItem[] => {
    const words = wordsOf(description);
    const sizes = sizesOf(description);
    // Words no catalogue item uses say nothing about which item is closest.
    const known = weight([...words].filter((w) => df.has(w))) || 1;
    return docs
      .map((d) => {
        const common = weight([...words].filter((w) => d.words.has(w)));
        if (!common) return { item: d.item, score: 0 };
        const sizeScore = !sizes.size || !d.sizes.size ? 0 : same(sizes, d.sizes) ? (0.5 * common) / known : -0.2; // the right size only helps the right kind of item
        return { item: d.item, score: common / known + (0.5 * common) / (weight(d.words) || 1) + sizeScore - (metalConflict(description, d.item) ? 0.2 : 0) - (typeConflict(description, d.item.name) ? 0.4 : 0) };
      })
      .filter((x) => x.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.item);
  };
}

/** Share of the item's own words that the description contains (0..1); 0 when the sizes disagree. */
export function coverage(item: CatalogueItem, description: string): number {
  const own = wordsOf(itemText(item));
  if (!own.size || sizeConflict(description, itemText(item)) || metalConflict(description, item) || typeConflict(description, item.name)) return 0;
  const words = wordsOf(description);
  return [...own].filter((w) => words.has(w)).length / own.size;
}
