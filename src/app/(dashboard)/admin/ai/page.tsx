"use client";

import { useEffect, useState } from "react";
import { PageHeader, SectionHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { apiDelete, apiFetch, apiPatch, apiPost } from "@/hooks/use-api";

interface AiSettings {
  providers: { id: string; name: string; keyUrl: string; keyPrefix?: string }[];
  keys: { provider: string; name: string; last4: string; readable: boolean; updatedBy: string; updatedAt: string }[];
  serverKey: boolean;
}

export default function AiSettingsPage() {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [provider, setProvider] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    let live = true;
    apiFetch("/api/ai-keys")
      .then((json) => {
        if (!live) return;
        if (json.success === false) return setError(json.error?.message ?? "Could not load the AI settings");
        setSettings(json.data);
        setProvider(json.data.providers[0]?.id ?? "");
      })
      .catch(() => live && setError("Could not load the AI settings. Check the connection and reload."));
    return () => {
      live = false;
    };
  }, []);

  async function run(what: string, call: () => Promise<{ success?: boolean; data?: AiSettings; error?: { message?: string } }>, ok: string) {
    setBusy(what);
    setError("");
    setDone("");
    try {
      const json = await call();
      if (json.success === false || !json.data) return setError(json.error?.message ?? "That did not work. Nothing was changed.");
      setSettings(json.data);
      setDone(ok);
    } catch {
      setError("Could not reach the server. Reload the page to see what is saved.");
    } finally {
      setBusy("");
    }
  }

  const chosen = settings?.providers.find((p) => p.id === provider);
  const replacing = settings?.keys.some((k) => k.provider === provider);

  function save() {
    const typed = key;
    setKey(""); // the key does not stay in the page, whether or not it is accepted
    void run("save", () => apiPost("/api/ai-keys", { provider, key: typed }), "The sample bill was read correctly. The key is saved.");
  }

  function remove(id: string, name: string) {
    if (!window.confirm(`Remove the ${name} key? You will have to paste it again to use it.`)) return;
    void run(id, () => apiDelete(`/api/ai-keys?provider=${encodeURIComponent(id)}`), `The ${name} key is removed.`);
  }

  return (
    <div className="space-y-6">
      <PageHeader kicker="Administration" title="AI settings" description="The AI that reads supplier bills in Invoice capture. It is used for nothing else." />

      {error && <p role="alert" className="text-[13px] font-medium text-neg">{error}</p>}
      {done && <p role="status" className="text-[13px] font-medium text-ink-700">{done}</p>}

      {settings && (
        <>
          <section>
            <SectionHeader title="Keys in use" />
            {settings.keys.length === 0 ? (
              <p className="text-[13.5px] text-ink-500">
                {settings.serverKey
                  ? "No key is saved here, so the one set up on the server is used."
                  : "No key yet. Bills are read with the basic reader, which cannot read every layout."}
              </p>
            ) : (
              <ul className="divide-y divide-paper-200 border border-paper-200">
                {settings.keys.map((k, i) => (
                  <li key={k.provider} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-ink-900">
                        {k.name} <span className="font-normal text-ink-500">· {i === 0 ? "used first" : "backup"}</span>
                      </div>
                      <div className="text-[12.5px] text-ink-500">
                        Ends in <span className="font-mono">{k.last4}</span> · saved {new Date(k.updatedAt).toLocaleDateString("en-IN")}
                        {k.updatedBy && ` by ${k.updatedBy}`}
                      </div>
                      {!k.readable && <div className="text-[12.5px] font-medium text-warn">This key can no longer be opened. Paste it again below.</div>}
                    </div>
                    <div className="flex gap-2">
                      {i > 0 && (
                        <Button type="button" size="sm" variant="secondary" disabled={!!busy} onClick={() => run(k.provider, () => apiPatch("/api/ai-keys", { provider: k.provider }), `${k.name} is now used first.`)}>
                          Use first
                        </Button>
                      )}
                      <Button type="button" size="sm" variant="secondary" disabled={!!busy} onClick={() => remove(k.provider, k.name)}>
                        Remove
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Not a <form>: a form sent before the page is ready would put the key in the address bar. */}
          <section className="max-w-xl space-y-4">
            <SectionHeader title={replacing ? "Replace a key" : "Add a key"} description="A second provider is used as a backup when the first is busy." />
            <FormSelect label="Provider" value={provider} disabled={!!busy} onChange={(e) => setProvider(e.target.value)}>
              {settings.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </FormSelect>
            <FormInput
              label="API key"
              aria-label="API key"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              value={key}
              disabled={!!busy}
              onChange={(e) => setKey(e.target.value)}
              placeholder={chosen?.keyPrefix ? `Starts with ${chosen.keyPrefix}` : "Paste the key"}
            />
            <div className="flex flex-wrap items-center gap-4">
              <Button type="button" disabled={!!busy || !key.trim() || !provider} onClick={save}>
                {busy === "save" ? "Reading a sample bill…" : "Test & save"}
              </Button>
              {chosen && (
                <a href={chosen.keyUrl} target="_blank" rel="noopener noreferrer" className="text-[13px] text-brand-700 underline">
                  Get a {chosen.name} key
                </a>
              )}
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-500">
              The key is stored encrypted and cannot be shown again. The text of each bill is sent to this provider under your account; rows with bank, GSTIN, PAN, phone or email details are left out.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
