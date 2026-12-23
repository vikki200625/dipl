"use client";

import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { AlertTriangle, Check, FolderKanban, Phone } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { useFetch, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { timeAgo } from "@/lib/format";

interface Issue {
  _id: string;
  project?: { _id: string; projectId: string; name: string } | null;
  reporterName: string;
  reporterPhone: string;
  description: string;
  photoMimeType?: string;
  status: "open" | "resolved";
  createdAt: string;
}

const displayPhone = (p: string) => (p.length === 12 && p.startsWith("91") ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : `+${p}`);

export default function DeliveryIssuesPage() {
  const canResolve = usePermission("inventory.issue");
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  // useFetch rebuilds its callback when this object's identity changes. Memoize it so
  // a response-triggered re-render doesn't create a new object and start another fetch.
  const extraParams = useMemo(() => ({ status: tab }), [tab]);
  const { data, loading, error, refetch } = useFetch<Issue>("/api/delivery-issues", extraParams);

  async function setStatus(id: string, status: "open" | "resolved") {
    setBusy(id);
    setActionError("");
    const res = await apiPatch(`/api/delivery-issues/${id}`, { status });
    setBusy(null);
    if (res.success === false) {
      setActionError(res.error?.message ?? "Could not update this issue");
      return;
    }
    refetch();
  }

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Operate · reported from WhatsApp"
        title="Delivery issues"
        description="Problems reported against a dispatch, straight from the recipient's WhatsApp — with whatever photo they attached."
      />

      <div className="inline-flex border border-paper-300 bg-paper-50 p-1">
        {(["open", "resolved"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={clsx(
              "px-3.5 py-1.5 text-[13px] font-medium capitalize transition-colors",
              tab === t ? "bg-ink-900 text-paper-50" : "text-ink-600 hover:text-ink-900"
            )}
          >
            {t}
          </button>
        ))}
      </div>

      {actionError && <p className="text-[13px] text-red-600">{actionError}</p>}

      {loading ? (
        <div className="text-[13px] text-ink-400">Loading…</div>
      ) : error ? (
        <div className="card-pad text-[13px] text-red-600">{error}</div>
      ) : data.length === 0 ? (
        <div className="card-pad text-[13px] text-ink-400">
          No {tab} issues. These show up when someone taps &ldquo;Report an issue&rdquo; on a delivery WhatsApp.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.map((i) => (
            <div key={i._id} className="card overflow-hidden flex flex-col">
              {i.photoMimeType && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/delivery-issues/${i._id}/photo`} alt="Reported issue" className="h-40 w-full object-cover" />
              )}
              <div className="p-4 space-y-2.5 flex-1 flex flex-col">
                <div className="flex items-center justify-between gap-2">
                  <Chip tone={i.status === "open" ? "red" : "green"}>
                    {i.status === "open" ? <AlertTriangle className="h-3 w-3" /> : <Check className="h-3 w-3" />}
                    {i.status}
                  </Chip>
                  <span className="text-[11px] text-ink-400">{timeAgo(i.createdAt)}</span>
                </div>

                {i.project && (
                  <div className="flex items-center gap-1.5 text-[12.5px] text-ink-700">
                    <FolderKanban className="h-3.5 w-3.5 text-ink-400 shrink-0" />
                    <span className="truncate">
                      {i.project.projectId} · {i.project.name}
                    </span>
                  </div>
                )}

                <p className="text-[13.5px] text-ink-900 leading-relaxed flex-1">{i.description}</p>

                <div className="flex items-center gap-1.5 text-[12px] text-ink-500">
                  <Phone className="h-3.5 w-3.5 text-ink-400 shrink-0" />
                  {i.reporterName} · {displayPhone(i.reporterPhone)}
                </div>

                {canResolve && (
                  <Button
                    size="sm"
                    variant={i.status === "open" ? "primary" : "secondary"}
                    disabled={busy === i._id}
                    onClick={() => setStatus(i._id, i.status === "open" ? "resolved" : "open")}
                  >
                    {busy === i._id ? "…" : i.status === "open" ? "Mark resolved" : "Reopen"}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
