import { readyProviders, type ReadyProvider } from "./ai-providers";

/**
 * Asks the AI models behind the supplier-bill reader, and nothing else.
 *
 * Providers are asked in order, model by model, because free limits are per model; the later ones are backups.
 * It never throws: null means "AI not available", and callers carry on without it.
 * Keys and provider error messages are never logged: some providers repeat part of the key in them.
 */
export const aiConfigured = async () => (await readyProviders()).length > 0;

/** Why an attempt gave no answer. */
export type AiFailure = "key" | "limit" | "answer" | "network";

interface AskOptions<T> {
  name: string;
  system: string;
  user: string;
  /** JSON schema in strict form: every property required, additionalProperties false. */
  schema: Record<string, unknown>;
  maxTokens: number;
  /** Epoch ms after which no further attempt is made. */
  deadline: number;
  /**
   * How incomplete an answer is: 0 is complete, higher is worse. An incomplete one is kept while the next model
   * is asked, and the best is returned. Without this the first answer in the right format is taken.
   */
  shortfall?: (value: T) => number;
  /** With an incomplete answer in hand, stop asking when less than this is left. */
  reserveMs?: number;
  /** Use exactly these instead of the configured ones (to try a key before saving it). */
  using?: ReadyProvider[];
  /** Told why each attempt failed. */
  onFailure?: (why: AiFailure) => void;
}

export async function askAi<T>(opts: AskOptions<T>): Promise<T | null> {
  const ready = opts.using ?? (await readyProviders());
  const best: Best<T> = { value: null, short: Infinity };
  let retryInMs: number | undefined;
  for (const p of ready) {
    const answer = await tryProvider<T>(p, opts, best);
    if (answer.value) return answer.value;
    retryInMs = Math.min(retryInMs ?? Infinity, answer.retryInMs ?? Infinity);
  }
  if (best.value) return best.value;
  // Everything is at its limit: wait once if it clears in time, rather than leave lines unmatched.
  if (retryInMs && Number.isFinite(retryInMs) && Date.now() + retryInMs + 5000 < opts.deadline) {
    await new Promise((r) => setTimeout(r, retryInMs));
    for (const p of ready) {
      const answer = await tryProvider<T>(p, opts, best);
      if (answer.value) return answer.value;
    }
  }
  return best.value;
}

/** Models can ignore the requested format, so an answer of the wrong shape counts as no answer. */
function fits(value: unknown, schema: Record<string, unknown>): boolean {
  const types = [schema.type].flat() as string[];
  if (value === null) return types.includes("null");
  if (Array.isArray(value)) return types.includes("array") && value.every((v) => fits(v, schema.items as Record<string, unknown>));
  if (typeof value === "object")
    return types.includes("object") && Object.entries(schema.properties as Record<string, Record<string, unknown>>).every(([k, s]) => fits((value as Record<string, unknown>)[k], s));
  if (typeof value === "number") return types.includes("number") || (types.includes("integer") && Number.isInteger(value));
  return types.includes(typeof value);
}

/** The least incomplete answer so far. */
interface Best<T> {
  value: T | null;
  short: number;
}

/** Ask one provider's models in turn, noting incomplete answers in `best`. `retryInMs` is the shortest wait any rate-limited model asked for. */
async function tryProvider<T>({ provider: p, key }: ReadyProvider, opts: AskOptions<T>, best: Best<T>): Promise<{ value: T | null; retryInMs?: number }> {
  let retryInMs: number | undefined;
  const preferred = process.env[p.modelVar]?.trim();
  for (const model of [...new Set([...(preferred ? [preferred] : []), ...p.models])]) {
    const left = opts.deadline - Date.now();
    if (left < (best.value ? (opts.reserveMs ?? 0) + 5000 : 1500)) break;
    const log = (what: string) => console.warn(`${p.name} ${model} ${opts.name}: ${what}`);
    try {
      const res = await fetch(p.url, {
        method: "POST",
        redirect: "error", // the key goes to this address and nowhere else
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(Math.min(best.value ? left - (opts.reserveMs ?? 0) : left, p.timeoutMs)),
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: opts.maxTokens,
          ...p.extras(model),
          messages: [
            { role: "system", content: opts.system },
            { role: "user", content: opts.user },
          ],
          response_format: { type: "json_schema", json_schema: { name: opts.name, strict: true, schema: opts.schema } },
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: { code?: string; type?: string }; title?: string } | null;
        const code = String(err?.error?.code ?? err?.error?.type ?? err?.title ?? "");
        log(`HTTP ${res.status} ${/^[a-z_ ]{1,40}$/i.test(code) ? code : ""}`);
        opts.onFailure?.(res.status === 401 || res.status === 403 ? "key" : res.status === 429 || res.status === 402 ? "limit" : "answer");
        if (res.status === 401 || res.status === 403) break; // a bad key fails on every model
        const wait = Number(res.headers.get("retry-after")) * 1000 + 250;
        if (res.status === 429 && wait > 250) retryInMs = Math.min(retryInMs ?? Infinity, wait);
        continue;
      }
      const json = (await res.json()) as { choices?: { finish_reason?: string; message?: { content?: string } }[] };
      const choice = json.choices?.[0];
      if (choice?.finish_reason === "length" || !choice?.message?.content) {
        log("no complete answer");
        opts.onFailure?.("answer");
        continue;
      }
      const value: unknown = JSON.parse(choice.message.content);
      if (!fits(value, opts.schema)) {
        log("answer in the wrong format");
        opts.onFailure?.("answer");
        continue;
      }
      const short = opts.shortfall?.(value as T) ?? 0;
      if (short <= 0) return { value: value as T };
      log("incomplete answer");
      if (!best.value || short < best.short) Object.assign(best, { value, short });
    } catch (err) {
      log(err instanceof Error ? err.name : "failed");
      opts.onFailure?.(err instanceof SyntaxError ? "answer" : "network");
    }
  }
  return { value: null, retryInMs };
}
