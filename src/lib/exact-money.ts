/**
 * Exact decimal arithmetic for prices, quantities and values. No rounding at
 * any step: a value is an integer `n` scaled by 10^-`s`, so 0.1 + 0.2 is
 * exactly 0.3 and 2.5 × 103.3333 is exactly 258.33325.
 *
 * Values are kept as decimal TEXT (e.g. "103.3333") in the database and
 * shown exactly as stored. Pure: safe to use on the server and in the browser.
 */

export interface Exact {
  /** Unscaled integer digits, with the sign. */
  n: bigint;
  /** Number of decimal places: value = n / 10^s. Always >= 0 after normalise(). */
  s: number;
}

/** Decimal128 (what MongoDB can hold exactly) allows 34 significant digits. */
export const MAX_SIGNIFICANT_DIGITS = 34;

const BIG0 = BigInt(0);
const BIG10 = BigInt(10);

const DECIMAL_RE = /^([+-])?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i;

/** Parse a decimal string or a finite JS number (via its shortest round-trip text). */
export function exact(x: string | number): Exact {
  const text = typeof x === "number" ? numberText(x) : x.trim();
  const m = DECIMAL_RE.exec(text);
  if (!m) throw new Error(`Not an exact decimal: "${text}"`);
  const [, sign, intPart, fracPart = "", expPart = "0"] = m;
  const exp = Number(expPart);
  const digits = BigInt(intPart + fracPart);
  let s = fracPart.length - exp;
  let n = sign === "-" ? -digits : digits;
  if (s < 0) {
    n *= BIG10 ** BigInt(-s);
    s = 0;
  }
  return normalise({ n, s });
}

function numberText(x: number): string {
  if (!Number.isFinite(x)) throw new Error(`Not a finite number: ${x}`);
  // String(x) is the shortest text that round-trips, so user-typed decimals stay as typed.
  return String(x);
}

/** Strip trailing zeros from the fraction so equal values have one representation. */
export function normalise(e: Exact): Exact {
  let { n, s } = e;
  while (s > 0 && n % BIG10 === BIG0) {
    n /= BIG10;
    s -= 1;
  }
  return { n, s };
}

function align(a: Exact, b: Exact): [bigint, bigint, number] {
  const s = Math.max(a.s, b.s);
  return [a.n * BIG10 ** BigInt(s - a.s), b.n * BIG10 ** BigInt(s - b.s), s];
}

export function add(a: Exact, b: Exact): Exact {
  const [x, y, s] = align(a, b);
  return normalise({ n: x + y, s });
}

export function sub(a: Exact, b: Exact): Exact {
  const [x, y, s] = align(a, b);
  return normalise({ n: x - y, s });
}

export function mul(a: Exact, b: Exact): Exact {
  return normalise({ n: a.n * b.n, s: a.s + b.s });
}

export function cmp(a: Exact, b: Exact): -1 | 0 | 1 {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function isZero(a: Exact): boolean {
  return a.n === BIG0;
}

export function min(a: Exact, b: Exact): Exact {
  return cmp(a, b) <= 0 ? a : b;
}

export function max(a: Exact, b: Exact): Exact {
  return cmp(a, b) >= 0 ? a : b;
}

/** Plain decimal text, exactly as the value is: no rounding, no exponent, no trailing zeros. */
export function toText(e: Exact): string {
  const { n, s } = normalise(e);
  const neg = n < BIG0;
  const digits = (neg ? -n : n).toString();
  if (s === 0) return (neg ? "-" : "") + digits;
  const padded = digits.padStart(s + 1, "0");
  const int = padded.slice(0, padded.length - s);
  const frac = padded.slice(padded.length - s);
  return (neg ? "-" : "") + int + "." + frac;
}

/** Converts to a JS number for ordinary arithmetic on quantities. Not for money. */
export function toNumber(e: Exact): number {
  return Number(toText(e));
}

/** Throws if the value would not fit MongoDB's exact decimal type (34 significant digits). */
export function assertStorable(e: Exact): Exact {
  const digits = (e.n < BIG0 ? -e.n : e.n).toString().length;
  if (digits > MAX_SIGNIFICANT_DIGITS)
    throw new Error(`Amount has ${digits} significant digits; the limit is ${MAX_SIGNIFICANT_DIGITS}`);
  return e;
}

/** Exact text for a stored money value, or undefined when absent. */
export function parseOptional(x: string | number | undefined | null): Exact | undefined {
  if (x === undefined || x === null || x === "") return undefined;
  return exact(x);
}

/** Exact sum of amounts given as decimal text or numbers. Blank or unreadable entries count as zero. */
export function sumTexts(items: Array<string | number | null | undefined>): string {
  let total = exact(0);
  for (const it of items) {
    if (it === undefined || it === null || it === "") continue;
    try {
      total = add(total, exact(it));
    } catch {
      /* an unreadable amount adds nothing */
    }
  }
  return toText(total);
}

/** Exact quantity × rate, as decimal text. */
export function mulTexts(a: string | number, b: string | number): string {
  return toText(mul(exact(a), exact(b)));
}
