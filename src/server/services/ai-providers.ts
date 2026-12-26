import { AiKey } from "@/server/models/ai-key";
import { open, seal } from "@/lib/secret-box";

/**
 * The AI companies the bill reader can use, and whose key is used. Addresses are fixed here on purpose: a key and
 * the bills must never be sent to an address typed into a form.
 */
export interface Provider {
  id: string;
  name: string;
  url: string;
  /** Where a person gets a key. */
  keyUrl: string;
  /** How this company's keys start, when they always start the same way. */
  keyPrefix?: string;
  keyVar: string;
  /** Env var naming a model to try before the listed ones. */
  modelVar: string;
  models: string[];
  timeoutMs: number;
  /** Request fields that keep the model from spending its answer on long reasoning. */
  extras: (model: string) => Record<string, unknown>;
  /** Offered on the settings page only once it has read real bills correctly. */
  tested: boolean;
}

export const PROVIDERS: Provider[] = [
  {
    id: "groq",
    name: "Groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    keyUrl: "https://console.groq.com/keys",
    keyPrefix: "gsk_",
    keyVar: "GROQ_API_KEY",
    modelVar: "GROQ_MODEL",
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
    timeoutMs: 20_000,
    extras: (model) => (model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low", include_reasoning: false } : { reasoning_effort: "none" }),
    tested: true,
  },
  {
    id: "nvidia",
    name: "NVIDIA",
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    keyUrl: "https://build.nvidia.com/settings/api-keys",
    keyPrefix: "nvapi-",
    keyVar: "NVIDIA_API_KEY",
    modelVar: "NVIDIA_MODEL",
    models: ["nvidia/nemotron-3.5-super-vl-120b-a12b", "qwen/qwen4-35b-a3b"],
    timeoutMs: 30_000,
    extras: () => ({ chat_template_kwargs: { enable_thinking: false } }),
    tested: true,
  },
  {
    id: "vercel",
    name: "Vercel AI Gateway (DeepSeek)",
    url: "https://ai-gateway.vercel.sh/v1/chat/completions",
    keyUrl: "https://vercel.com/dashboard/ai-gateway",
    keyVar: "AI_GATEWAY_API_KEY",
    modelVar: "AI_GATEWAY_MODEL",
    models: ["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4-pro"],
    timeoutMs: 30_000,
    extras: () => ({}),
    tested: false,
  },
];

/** A provider together with the key to use. Server memory only: never log it or send it to a browser. */
export interface ReadyProvider {
  provider: Provider;
  key: string;
}

const purposeOf = (providerId: string) => `ai-key:${providerId}`;

const fromEnv = (): ReadyProvider[] =>
  PROVIDERS.flatMap((provider) => {
    const key = process.env[provider.keyVar]?.trim();
    return key ? [{ provider, key }] : [];
  });

/** Keys saved in the app come first; the server's own keys are used only when none is saved. */
export async function readyProviders(): Promise<ReadyProvider[]> {
  const rows = await AiKey.find({}).sort({ rank: 1 }).select("+sealed").lean();
  if (!rows.length) return fromEnv();
  return rows.flatMap((r) => {
    const provider = PROVIDERS.find((p) => p.id === r.provider);
    const key = provider && open(r.sealed, purposeOf(r.provider));
    return provider && key ? [{ provider, key }] : [];
  });
}

export async function saveKey(provider: Provider, key: string, userId: string) {
  const last = await AiKey.findOne({}).sort({ rank: -1 }).select("rank").lean();
  await AiKey.updateOne(
    { provider: provider.id },
    { $set: { sealed: seal(key, purposeOf(provider.id)), last4: key.slice(-4), updatedBy: userId }, $setOnInsert: { rank: (last?.rank ?? 0) + 1 } },
    { upsert: true }
  );
}

/** What the settings page may know: never the key itself. */
export async function describeKeys() {
  const rows = await AiKey.find({}).sort({ rank: 1 }).select("+sealed").populate("updatedBy", "name").lean();
  return {
    providers: PROVIDERS.filter((p) => p.tested).map(({ id, name, keyUrl, keyPrefix }) => ({ id, name, keyUrl, keyPrefix })),
    keys: rows.map((r) => ({
      provider: r.provider,
      name: PROVIDERS.find((p) => p.id === r.provider)?.name ?? r.provider,
      last4: r.last4,
      /** False when AUTH_SECRET changed since it was saved: the key must be pasted again. */
      readable: open(r.sealed, purposeOf(r.provider)) !== null,
      updatedBy: (r.updatedBy as unknown as { name?: string } | null)?.name ?? "",
      updatedAt: r.updatedAt,
    })),
    serverKey: fromEnv().length > 0,
  };
}
