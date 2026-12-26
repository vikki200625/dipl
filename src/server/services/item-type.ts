/**
 * What kind of thing an item is (tee, elbow, flange …), read from its wording. Used to refuse a match between
 * different kinds: a 25 x 15 tee and a 25 x 15 coupling share almost every word and the size, yet are not the same item.
 * Text that names no known kind is never refused; the person checks it.
 */

/** Kind → the words for it, common misspellings included. Socket and coupling are kept apart, as the inventory lists both. */
const KINDS: Record<string, string[]> = {
  elbow: ["ELBOW", "ELBOIW", "BEND"],
  tee: ["TEE"],
  cross: ["CROSS"],
  coupling: ["COUPLING", "COUPLER"],
  socket: ["SOCKET"],
  bushing: ["BUSHING", "BUSH"],
  union: ["UNION"],
  nipple: ["NIPPLE", "NIPPAL", "NIPPEL"],
  adapter: ["ADAPTER", "ADAPTOR"],
  flange: ["FLANGE"],
  plate: ["PLATE", "DUMMY", "BLIND", "ORIFACE", "ORIFICE"],
  cap: ["CAP"],
  plug: ["PLUG"],
  valve: ["VALVE", "NRV", "BUTTERFLY"],
  strainer: ["STRAINER"],
  gauge: ["GAUGE", "GUAGE"],
  switch: ["SWITCH"],
  bolt: ["BOLT"],
  nut: ["NUT"],
  washer: ["WASHER"],
  fastener: ["FASTENER", "FASTNER", "ANCHOR"],
  rod: ["ROD"],
  clamp: ["CLAMP", "CLIP"],
  gasket: ["GASKET"],
  dropper: ["DROPPER"],
  nozzle: ["NOZZLE", "NOZZEL"],
  extinguisher: ["EXTINGUISHER"],
  bucket: ["BUCKET"],
  drum: ["DRUM", "REEL"],
  box: ["BOX", "CABINET"],
  detector: ["DETECTOR"],
  hooter: ["HOOTER", "SOUNDER"],
  panel: ["PANEL"],
  callpoint: ["MCP", "CALLPOINT"],
  module: ["MODULE"],
  battery: ["BATTERY"],
  indicator: ["INDICATOR"],
  cable: ["CABLE", "WIRE", "SQMM"],
  paint: ["PAINT", "PRIMER"],
  cement: ["CEMENT"],
};
/** Words that name an item only when nothing else does: "pipe clamp", "reducing tee", "hose box", "sprinkler head elbow". */
const WEAK_KINDS: Record<string, string[]> = {
  reducer: ["REDUCER"],
  pipe: ["PIPE"],
  hose: ["HOSE"],
  hydrant: ["HYDRANT", "HYDRENT"],
  sprinkler: ["SPRINKLER", "SPRINKER"],
};
/** Variants inside one kind. Two items that each state one must share it. */
const VARIANTS: Record<string, string[]>[] = [
  { butterfly: ["BUTTERFLY"], ball: ["BALL"], gate: ["GATE"], globe: ["GLOBE"], check: ["NRV", "CHECK"], foot: ["FOOT"] },
  { smoke: ["SMOKE"], heat: ["HEAT"] },
  { pendent: ["PENDENT", "PENDANT"], upright: ["UPRIGHT"], sidewall: ["SIDEWALL"] },
  { abc: ["ABC"], co2: ["CO2"], foam: ["FOAM"] },
];

const wordTable = (groups: Record<string, string[]>) => new Map(Object.entries(groups).flatMap(([kind, words]) => words.map((w) => [w, kind] as const)));
const STRONG = wordTable(KINDS);
const WEAK = wordTable(WEAK_KINDS);
const VARIANT_TABLES = VARIANTS.map(wordTable);
const LONG_WORDS = [...STRONG, ...WEAK].filter(([w]) => w.length >= 6);

/** One letter wrong, missing, added or swapped with its neighbour. */
function oneSlip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [ra, rb] = [a.slice(i), b.slice(i)];
  return ra.slice(1) === rb.slice(1) || ra.slice(1) === rb || ra === rb.slice(1) || (ra.length > 1 && ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2));
}

function wordsIn(text: string): string[] {
  return text
    .toUpperCase()
    .replace(/BUTTER\s*FLY|BUTTERLFY/g, "BUTTERFLY")
    .replace(/NON[\s-]*RETURN/g, "NRV")
    .replace(/CALL\s*POINT/g, "CALLPOINT")
    .replace(/SIDE\s*WALL/g, "SIDEWALL")
    .replace(/CO\s*2\b/g, "CO2")
    .replace(/SOCKET\s*-?\s*WELD(?:ED|ING)?/g, " ") // how it is joined, not what it is
    .replace(/(\d)SQ\s*\.?\s*MM/g, "$1 SQMM")
    .replace(/[^A-Z0-9]+/g, " ")
    .split(" ")
    .map((w) => (w.length > 3 ? w.replace(/S$/, "") : w));
}

function kindsIn(words: string[]): Set<string> {
  const strong = new Set<string>();
  const weak = new Set<string>();
  for (const w of words) {
    // "Flanged" and "threaded" describe an end, so only undescriptive long words may be a slip of the pen.
    const slip = w.length >= 6 && !w.endsWith("ED") ? LONG_WORDS.find(([k]) => oneSlip(w, k))?.[1] : undefined;
    const kind = STRONG.get(w) ?? WEAK.get(w) ?? slip;
    if (kind) (kind in KINDS ? strong : weak).add(kind);
  }
  return strong.size ? strong : weak;
}

/** The kinds a text names. "Control module FOR valve" is a module, so what follows "for" or "with" counts only if nothing else does. */
export function kindsOf(text: string): Set<string> {
  const main = kindsIn(wordsIn(text.split(/\b(?:for|with|suitable)\b/i)[0]));
  return main.size ? main : kindsIn(wordsIn(text));
}

const disjoint = (a: Set<string>, b: Set<string>) => a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));

/** True when both texts say what they are and it is not the same kind of thing. */
export function typeConflict(a: string, b: string): boolean {
  if (disjoint(kindsOf(a), kindsOf(b))) return true;
  const [wa, wb] = [wordsIn(a), wordsIn(b)];
  const pick = (table: Map<string, string>, words: string[]) => new Set(words.flatMap((w) => table.get(w) ?? []));
  return VARIANT_TABLES.some((t) => disjoint(pick(t, wa), pick(t, wb)));
}
