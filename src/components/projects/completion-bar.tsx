"use client";

import { useState, type FormEvent } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Meter } from "@/components/ui/status-badge";
import { apiPatch } from "@/hooks/use-api";

/** The project's completion, updated right here rather than through the project form. */
export function CompletionBar({
  projectId,
  progress,
  canUpdate,
  onSaved,
}: {
  projectId: string;
  progress: number;
  canUpdate: boolean;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function close() {
    setDraft(null);
    setError("");
  }

  async function save(ev: FormEvent) {
    ev.preventDefault();
    const value = Number(draft);
    if (!draft?.trim() || !(value >= 0 && value <= 100)) return setError("Enter a number from 0 to 100.");
    if (value === progress) return close();
    setSaving(true);
    setError("");
    const res = await apiPatch(`/api/projects/${projectId}/progress`, { progress: value });
    setSaving(false);
    if (res.success === false) return setError(res.error?.message ?? "Could not update completion.");
    close();
    onSaved();
  }

  return (
    <div className="mt-5 card-pad">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="label shrink-0">Completion</span>
        <div className="min-w-16 flex-1">
          <Meter pct={progress} tone={progress >= 100 ? "pos" : "brand"} />
        </div>
        {draft === null ? (
          <>
            <span className="tnum font-serif text-[22px] leading-none text-ink-900 w-14 text-right">{progress}%</span>
            {canUpdate && (
              <Button variant="secondary" size="sm" onClick={() => setDraft(String(progress))}>
                <Pencil className="h-3.5 w-3.5" /> Update
              </Button>
            )}
          </>
        ) : (
          <form onSubmit={save} noValidate className="flex items-center gap-2">
            <input
              className="field !w-20 text-right"
              type="number"
              inputMode="decimal"
              min={0}
              max={100}
              step="any"
              aria-label="Completion (%)"
              autoFocus
              onFocus={(ev) => ev.target.select()}
              onKeyDown={(ev) => ev.key === "Escape" && !saving && close()}
              value={draft}
              onChange={(ev) => setDraft(ev.target.value)}
              disabled={saving}
            />
            <span className="text-[13px] text-ink-500">%</span>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={close} disabled={saving}>
              Cancel
            </Button>
          </form>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-[13px] text-neg">{error}</p>}
    </div>
  );
}
