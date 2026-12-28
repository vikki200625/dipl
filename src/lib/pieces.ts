import { isMetreUnit, qty } from "@/lib/format";

/**
 * Pipe is stocked, priced and sent by the metre, but people also count the lengths.
 * That count is always typed by hand and never worked out from the metres: 63 Mtr can
 * be 10 pieces. CPVC is stocked by the piece already, so it is left out.
 */
export function takesPieces(unit?: string, name?: string) {
  return isMetreUnit(unit) && /\bpipes?\b/i.test(name ?? "") && !/pvc/i.test(name ?? "");
}

/** How the count is stored on a movement. One send can be saved as several rows (one per
 * purchase price), so every row carries the count for the whole send and what it covers. */
export interface PieceMark {
  /** Pieces in the whole send, as typed. */
  pieces?: number;
  /** The metres that count is for. */
  piecesFor?: number;
  /** Shared by every row of the same send. */
  sendId?: string;
}

const EPS = 1e-6;
const same = (a: number, b?: number) => b !== undefined && Math.abs(a - b) < EPS;
const sum4 = (a: number, b: number) => Math.round((a + b) * 10000) / 10000;

/** Typed count → number, undefined when left empty, null when it isn't a whole number above zero. */
export function parsePieces(raw: unknown): number | undefined | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 1_000_000 ? n : null;
}

export const PIECES_ERROR = "Pieces must be a whole number, like 10";

/** "63 MTR (10 pc)", or just "63 MTR" when no count was typed. */
export function withPieces(quantityText: string, pieces?: number) {
  return pieces ? `${quantityText} (${pieces.toLocaleString("en-IN")} pc)` : quantityText;
}

/** A single saved row. When it is only part of a send it reads "5 MTR of 63 MTR (10 pc)", never claiming the whole count. */
export function rowQty(r: { quantity: number } & PieceMark, unit?: string) {
  const text = qty(r.quantity, unit);
  if (!r.pieces || !r.piecesFor) return text;
  return same(r.quantity, r.piecesFor) ? withPieces(text, r.pieces) : `${text} of ${withPieces(qty(r.piecesFor, unit), r.pieces)}`;
}

/** Rows as they should print: the price-batch rows of one counted send become one line again. */
export function mergeSends<T extends { quantity: number } & PieceMark>(rows: T[], onJoin?: (into: T, row: T) => void): T[] {
  const bySend = new Map<string, T>();
  const out: T[] = [];
  for (const r of rows) {
    const first = r.sendId ? bySend.get(r.sendId) : undefined;
    if (first) {
      onJoin?.(first, r);
      first.quantity = sum4(first.quantity, r.quantity);
      continue;
    }
    const copy = { ...r };
    if (r.sendId) bySend.set(r.sendId, copy);
    out.push(copy);
  }
  return out;
}

/** The same for project movements, whose value is quantity × rate: the joined line keeps the exact total value. */
export function mergeMoves<T extends { quantity: number; product?: { purchasePrice?: number } } & PieceMark>(rows: T[]): T[] {
  return mergeSends(rows, (into, row) => {
    const value = into.quantity * (into.product?.purchasePrice ?? 0) + row.quantity * (row.product?.purchasePrice ?? 0);
    if (into.product) into.product = { ...into.product, purchasePrice: value / (into.quantity + row.quantity) };
  });
}

/** Pieces in a set of rows, only when every row's count is known in full. */
export function totalPieces(rows: ({ quantity: number } & PieceMark)[]): number | undefined {
  const merged = mergeSends(rows);
  if (merged.length === 0 || merged.some((r) => !r.pieces || !same(r.quantity, r.piecesFor))) return undefined;
  return merged.reduce((s, r) => s + r.pieces!, 0);
}
