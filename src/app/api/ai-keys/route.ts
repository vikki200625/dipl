import { NextRequest, NextResponse } from "next/server";
import { AiKey } from "@/server/models/ai-key";
import { PROVIDERS, describeKeys, saveKey } from "@/server/services/ai-providers";
import { tryAiKey } from "@/server/services/invoice-ai";
import { createAuditLog } from "@/lib/audit";
import { errorResponse, successResponse, withAuth } from "@/lib/api-utils";

/** Trying a key reads a sample bill, which can take several seconds. */
export const maxDuration = 60;

type User = Parameters<Parameters<typeof withAuth>[0]>[0];

const REFUSED = {
  key: "That key was not accepted. Check that you copied all of it and that it is still active.",
  limit: "The key works, but its account is at its limit or out of credit. Wait a minute or check the account, then try again.",
  answer: "The key works, but the sample bill was not read correctly, so it was not saved. Try again, or use another provider.",
  network: "The provider did not answer in time. Nothing was saved; try again in a minute.",
};

/**
 * Every request here goes through this. Admins only, by role, so it can't be ticked on for anyone else.
 * Errors are replaced by a plain message, because database errors can repeat the value they were given.
 */
async function adminOnly(handler: (user: User) => Promise<NextResponse>) {
  let res: NextResponse;
  try {
    res = await withAuth(async (user) => (user.role === "ADMIN" ? handler(user) : errorResponse("Only an Admin can manage AI keys", "FORBIDDEN", 403)));
  } catch {
    console.error("AI settings request failed");
    res = errorResponse("Something went wrong. Nothing was changed.", "SERVER_ERROR", 500);
  }
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export const GET = () => adminOnly(async () => successResponse(await describeKeys()));

/** Try a key and, only if it reads the sample bill correctly, save it encrypted. The key is never sent back. */
export const POST = (req: NextRequest) =>
  adminOnly(async (user) => {
    const body = await req.json().catch(() => null);
    const provider = PROVIDERS.find((p) => p.tested && p.id === body?.provider);
    if (!provider) return errorResponse("Choose a provider", "VALIDATION_ERROR", 400);
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!/^[\x21-\x7e]{20,300}$/.test(key)) return errorResponse("Paste the whole key, with no spaces in it", "VALIDATION_ERROR", 400);
    // Checked before anything is sent, so one company's key never reaches another.
    if (provider.keyPrefix && !key.startsWith(provider.keyPrefix))
      return errorResponse(`That is not a ${provider.name} key. ${provider.name} keys start with ${provider.keyPrefix}`, "VALIDATION_ERROR", 400);

    const failure = await tryAiKey({ provider, key });
    if (failure) return errorResponse(REFUSED[failure], "KEY_REFUSED", 422);

    const had = await AiKey.exists({ provider: provider.id });
    await saveKey(provider, key, user.id);
    await createAuditLog({ userId: user.id, action: had ? "update" : "create", module: "ai_settings", newValue: { provider: provider.name, endsWith: key.slice(-4) } });
    return successResponse(await describeKeys(), had ? 200 : 201);
  });

/** Ask this provider first; the others become backups. */
export const PATCH = (req: NextRequest) =>
  adminOnly(async (user) => {
    const id = String((await req.json().catch(() => null))?.provider ?? "");
    const first = await AiKey.findOne({}).sort({ rank: 1 }).select("rank").lean();
    const moved = await AiKey.findOneAndUpdate({ provider: id }, { $set: { rank: (first?.rank ?? 1) - 1 } }).lean();
    if (!moved) return errorResponse("That key no longer exists", "NOT_FOUND", 404);
    await createAuditLog({ userId: user.id, action: "update", module: "ai_settings", newValue: { usedFirst: id } });
    return successResponse(await describeKeys());
  });

export const DELETE = (req: NextRequest) =>
  adminOnly(async (user) => {
    const id = req.nextUrl.searchParams.get("provider") ?? "";
    const gone = await AiKey.findOneAndDelete({ provider: id }).lean();
    if (!gone) return errorResponse("That key no longer exists", "NOT_FOUND", 404);
    await createAuditLog({ userId: user.id, action: "delete", module: "ai_settings", previousValue: { provider: id, endsWith: gone.last4 } });
    return successResponse(await describeKeys());
  });
