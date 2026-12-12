import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { Category } from "@/server/models/category";
import { Material } from "@/server/models/material";

/** Short category code: 2-6 uppercase letters/digits, starts with a letter. */
export const MATERIAL_CODE_RE = /^[A-Z][A-Z0-9]{1,5}$/;

/** Normalises a raw code the user typed into uppercase. */
export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

/** Case-insensitive lookup of a category's code by its name. Returns null if none. */
export async function categoryCodeFor(categoryName: string): Promise<string | null> {
  await connectDB();
  const name = categoryName.trim();
  if (!name) return null;
  const cat = await Category.findOne({
    name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
    isDeleted: { $ne: true },
  }).lean();
  return cat?.code ? normalizeCode(cat.code) : null;
}

/**
 * Allocates the next SKU for a category: `<CODE>-<NNN>` (3-digit, atomic per
 * category via the `counters` collection, seeded from the highest existing
 * `<CODE>-<n>` so gaps from deleted items are never reused).
 *
 * Throws if the category has no code set.
 */
export async function allocateMaterialCode(categoryName: string): Promise<string> {
  await connectDB();
  const code = await categoryCodeFor(categoryName);
  if (!code) {
    throw new Error(
      `Category "${categoryName}" has no code. Set a code on the category first, then add materials.`
    );
  }

  const db = mongoose.connection.db;
  if (!db) throw new Error("Database is not connected");

  const counters = db.collection<{ _id: string; seq: number }>("counters");
  const counterId = `material_code_${code}`;
  const prefix = `${code}-`;

  // Seed once from the highest number ever used with this prefix (not a count).
  if (!(await counters.findOne({ _id: counterId }))) {
    const re = new RegExp(`^${code}-(\\d+)$`, "i");
    const used = await db
      .collection<Record<string, string>>("materials")
      .find({ productId: re }, { projection: { productId: 1 } })
      .toArray();
    const highest = used.reduce((max, doc) => {
      const n = Number(String(doc.productId).slice(prefix.length));
      return Number.isFinite(n) ? Math.max(max, n) : max;
    }, 0);
    await counters.updateOne({ _id: counterId }, { $setOnInsert: { seq: highest } }, { upsert: true });
  }

  const counter = await counters.findOneAndUpdate(
    { _id: counterId },
    { $inc: { seq: 1 } },
    { returnDocument: "after", upsert: true }
  );
  if (!counter) throw new Error(`Could not allocate a material code for ${code}`);

  return `${prefix}${String(counter.seq).padStart(3, "0")}`;
}

/** Resets the atomic counter for a category code to the highest number in use (used by migrations). */
export async function reseedMaterialCounter(code: string): Promise<void> {
  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error("Database is not connected");
  const norm = normalizeCode(code);
  const re = new RegExp(`^${norm}-(\\d+)$`, "i");
  const used = await db
    .collection<Record<string, string>>("materials")
    .find({ productId: re }, { projection: { productId: 1 } })
    .toArray();
  const highest = used.reduce((max, doc) => {
    const n = Number(String(doc.productId).slice(norm.length + 1));
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
  await db
    .collection<{ _id: string; seq: number }>("counters")
    .updateOne({ _id: `material_code_${norm}` }, { $set: { seq: highest } }, { upsert: true });
}

/** Counts materials in a category (case-insensitive), used to lock code edits. */
export async function materialsInCategory(categoryName: string): Promise<number> {
  await connectDB();
  const name = categoryName.trim();
  if (!name) return 0;
  return Material.countDocuments({
    category: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
  });
}
