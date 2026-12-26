import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import {
  successResponse,
  errorResponse,
  paginatedResponse,
  getAuthenticatedUser,
  parsePaginationParams,
  prefixRegex,
} from "@/lib/api-utils";
import { createAuditLog } from "@/lib/audit";
import type { Permission } from "@/config/permissions";
import type { Model } from "mongoose";
import { isValidObjectId } from "mongoose";
import type { getAuthenticatedUser as GetAuthUser } from "@/lib/api-utils";

/** Fields never settable via generic create/update bodies — they are system-managed. */
const PROTECTED_FIELDS = [
  "_id",
  "createdBy",
  "createdAt",
  "updatedAt",
  "isDeleted",
  "deletedAt",
  "deletedBy",
  "deletedByName",
  "deleteApprovedBy",
];

function stripProtectedFields(body: Record<string, unknown>): Record<string, unknown> {
  const clean = { ...body };
  for (const field of PROTECTED_FIELDS) delete clean[field];
  return clean;
}

/** Keeps only the fields this route accepts, so a hand-made request can't set anything the app itself doesn't. */
function allowedFields(rawBody: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(stripProtectedFields(rawBody)).filter(([k]) => fields.includes(k)));
}

type Present = (user: AuthUser, doc: Record<string, unknown>) => Record<string, unknown>;

/** Only allows a whitelisted set of top-level keys to be used for sorting, to avoid unvalidated field names. */
function sanitizeSortField(sort: string, fallback: string): string {
  return /^-?[a-zA-Z0-9_.]+$/.test(sort) ? sort : fallback;
}

/** The scope is ANDed on, never merged in: it may itself be a condition on _id and must not replace the id asked for. */
function scopedFilter(id: string, scope: Record<string, unknown> | null | undefined) {
  return { _id: id, isDeleted: { $ne: true }, ...(scope ? { $and: [scope] } : {}) };
}

type AuthUser = NonNullable<Awaited<ReturnType<typeof GetAuthUser>>>;

interface ListOptions {
  model: Model<unknown>;
  permission: Permission;
  searchFields?: string[];
  populate?: string | string[];
  defaultSort?: string;
  filterFn?: (params: URLSearchParams) => Record<string, unknown>;
  /** Restricts which records a user may see beyond their permission, e.g. a Project Manager's assigned projects. */
  scopeFn?: (user: AuthUser) => Record<string, unknown> | null;
  /** Lets holders of another permission read a cut-down version of the list, to choose from in a form. */
  pickList?: { permission: Permission; select: string };
  /** Leaves out what this user may not see of each record. */
  present?: Present;
}

export async function handleList(req: NextRequest, options: ListOptions) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  const fullView = user.permissions.includes(options.permission);
  const pickList = !fullView && options.pickList && user.permissions.includes(options.pickList.permission) ? options.pickList : null;
  if (!fullView && !pickList) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const params = req.nextUrl.searchParams;
  const { page, limit, sort: rawSort, search, skip } = parsePaginationParams(params);
  const defaultSort = options.defaultSort || "-createdAt";
  const sort = sanitizeSortField(rawSort, defaultSort);

  const filter: Record<string, unknown> = {};

  if (search.trim() && options.searchFields?.length) {
    filter.$or = options.searchFields.map((f) => ({
      [f]: prefixRegex(search),
    }));
  }

  if (options.filterFn) {
    Object.assign(filter, options.filterFn(params));
  }

  const scope = options.scopeFn?.(user);
  if (scope) filter.$and = [...((filter.$and as unknown[] | undefined) ?? []), scope];

  // Always enforced last so filterFn/scope can never resurrect soft-deleted records.
  filter.isDeleted = { $ne: true };

  const sortObj: Record<string, 1 | -1> = {};
  if (sort.startsWith("-")) {
    sortObj[sort.slice(1)] = -1;
  } else {
    sortObj[sort] = 1;
  }

  let query = options.model.find(filter).sort(sortObj).skip(skip).limit(limit);
  if (pickList) query = query.select(pickList.select);
  if (options.populate) {
    const pops = Array.isArray(options.populate) ? options.populate : [options.populate];
    for (const p of pops) query = query.populate(p);
  }

  const [data, total] = await Promise.all([
    query.lean(),
    options.model.countDocuments(filter),
  ]);

  const rows = data as unknown as Record<string, unknown>[];
  return paginatedResponse(options.present ? rows.map((r) => options.present!(user, r)) : rows, total, page, limit);
}

interface GetOptions {
  model: Model<unknown>;
  permission: Permission;
  populate?: string | string[];
  scopeFn?: (user: AuthUser) => Record<string, unknown> | null;
  /** Leaves out what this user may not see of the record. */
  present?: Present;
}

export async function handleGet(id: string, options: GetOptions) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes(options.permission))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  if (!isValidObjectId(id)) return errorResponse("Invalid ID", "INVALID_ID", 400);

  const scope = options.scopeFn?.(user);
  let query = options.model.findOne(scopedFilter(id, scope));
  if (options.populate) {
    const pops = Array.isArray(options.populate) ? options.populate : [options.populate];
    for (const p of pops) query = query.populate(p);
  }

  const doc = await query.lean();
  if (!doc) return errorResponse("Not found", "NOT_FOUND", 404);
  return successResponse(options.present ? options.present(user, doc as Record<string, unknown>) : doc);
}

interface CreateOptions {
  model: Model<unknown>;
  permission: Permission;
  module: string;
  /** The only fields a new record may be given. Anything else in the body is ignored. */
  fields: readonly string[];
  /** Extra role rule on the new record; return a message to refuse it. */
  guard?: (user: AuthUser, body: Record<string, unknown>) => string | null;
}

export async function handleCreate(
  req: NextRequest,
  options: CreateOptions
) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes(options.permission))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  try {
    const rawBody = await req.json();
    const body = allowedFields(rawBody, options.fields);
    const refused = options.guard?.(user, body);
    if (refused) return errorResponse(refused, "FORBIDDEN", 403);
    const doc = await options.model.create({ ...body, createdBy: user.id, isDeleted: false });

    await createAuditLog({
      userId: user.id,
      action: "create",
      module: options.module,
      recordId: (doc as unknown as { _id: string })._id.toString(),
      newValue: body,
    });

    return successResponse(doc, 201);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Create failed";
    if (msg.includes("duplicate key") || msg.includes("E11000")) {
      return errorResponse("Duplicate entry", "DUPLICATE", 409);
    }
    return errorResponse(msg, "CREATE_ERROR", 400);
  }
}

interface UpdateOptions {
  model: Model<unknown>;
  permission: Permission;
  module: string;
  scopeFn?: (user: AuthUser) => Record<string, unknown> | null;
  /** The only fields this route may change. Anything else in the body is ignored. */
  fields: readonly string[];
  /** Extra role rule on the change itself; return a message to refuse it. */
  guard?: (user: AuthUser, body: Record<string, unknown>, previous: Record<string, unknown>) => string | null;
  /** Leaves out what this user may not see of the saved record. */
  present?: Present;
  /** Runs once the change is saved. */
  onSaved?: (user: AuthUser, previous: Record<string, unknown>, saved: Record<string, unknown>) => Promise<void>;
}

export async function handleUpdate(
  id: string,
  req: NextRequest,
  options: UpdateOptions
) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes(options.permission))
    return errorResponse("Forbidden", "FORBIDDEN", 403);

  if (!isValidObjectId(id)) return errorResponse("Invalid ID", "INVALID_ID", 400);

  try {
    const rawBody = await req.json();
    const body = allowedFields(rawBody, options.fields);
    const scope = options.scopeFn?.(user);
    const previous = await options.model.findOne(scopedFilter(id, scope)).lean();
    if (!previous) return errorResponse("Not found", "NOT_FOUND", 404);
    const refused = options.guard?.(user, body, previous as Record<string, unknown>);
    if (refused) return errorResponse(refused, "FORBIDDEN", 403);

    const doc = await options.model
      .findByIdAndUpdate(id, { $set: body }, { new: true, runValidators: true })
      .lean();

    await createAuditLog({
      userId: user.id,
      action: "update",
      module: options.module,
      recordId: id,
      previousValue: previous as Record<string, unknown>,
      newValue: body,
    });
    if (doc) await options.onSaved?.(user, previous as Record<string, unknown>, doc as Record<string, unknown>);

    return successResponse(options.present && doc ? options.present(user, doc as Record<string, unknown>) : doc);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    return errorResponse(msg, "UPDATE_ERROR", 400);
  }
}
