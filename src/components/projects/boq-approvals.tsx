"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { canApproveOverBoq } from "@/config/permissions";
import { useUserRole } from "@/hooks/use-permission";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import { qty, shortDate } from "@/lib/format";

interface Approval {
  _id: string;
  project: { _id: string; projectId: string; name: string };
  productId: string;
  name: string;
  size?: string;
  unit: string;
  quantity: number;
  planned: number;
  asked: number;
  overBy: number;
  expectedDate: string;
  status: "pending" | "rejected";
  createdAt: string;
  createdBy?: { name: string };
  decidedBy?: { name: string };
  decisionNote?: string;
}

/**
 * Requests that go over the BOQ, or aren't on it, and are waiting for a decision. On a project page it shows that
 * project's (with recent rejections); without a project it lists every project's. Renders nothing
 * when there is nothing waiting. `refreshKey` changes make it reload.
 */
export function BoqApprovals({ projectId, refreshKey, onDecided }: { projectId?: string; refreshKey?: number; onDecided?: () => void }) {
  const canApprove = canApproveOverBoq(useUserRole());
  const [rows, setRows] = useState<Approval[]>([]);
  const [busy, setBusy] = useState("");
  const [rejecting, setRejecting] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  const load = useCallback(() => {
    apiFetch(`/api/requirement-approvals${projectId ? `?project=${projectId}` : ""}`).then((j) => {
      if (j.success) setRows(j.data);
    });
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  async function decide(r: Approval, action: "approve" | "reject") {
    setBusy(r._id);
    setMessage(null);
    const res = await apiPatch(`/api/requirement-approvals/${r._id}`, { action, note: action === "reject" ? reason : "" });
    setBusy("");
    if (res.success === false) {
      setMessage({ text: `${r.name}: ${res.error?.message ?? "could not save the decision"}`, bad: true });
    } else {
      setRejecting("");
      setReason("");
      const short = res.data.short ?? 0;
      setMessage({
        text:
          action === "reject"
            ? `${r.name}: request rejected.`
            : `${r.name}: approved. ${qty(r.quantity, r.unit)} requested${short > 0 ? `, ${qty(short, r.unit)} of it not in stock yet` : ""}.`,
        bad: false,
      });
      onDecided?.();
    }
    load();
  }

  const waiting = rows.filter((r) => r.status === "pending").length;
  if (rows.length === 0 && !message) return null;

  return (
    <section className="card overflow-hidden" aria-label="Requests over or outside the BOQ">
      <div className="flex items-start gap-2.5 border-b border-paper-200 px-4 py-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-neg" />
        <div>
          <h2 className="text-[14px] font-semibold text-ink-900">
            {waiting > 0 ? `${waiting} request${waiting === 1 ? "" : "s"} over or outside the BOQ waiting for approval` : "Requests over or outside the BOQ"}
          </h2>
          <p className="text-[12px] text-ink-500">These are not counted as requested, and nothing can be sent, until approved.</p>
        </div>
      </div>
      {message && (
        <p role="status" className={`px-4 py-2 text-[12.5px] ${message.bad ? "text-neg" : "text-pos"}`}>
          {message.text}
        </p>
      )}
      <ul className="divide-y divide-paper-200">
        {rows.map((r) => (
          <li key={r._id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-ink-900">
                {r.name}
                {r.size && <span className="font-normal text-ink-500"> · {r.size}</span>}
              </div>
              <div className="mt-0.5 text-[12px] text-ink-700">
                Wants <b className="tnum">{qty(r.quantity, r.unit)}</b> ·{" "}
                {r.planned > 0 ? (
                  <>
                    BOQ {r.planned}, already asked {r.asked} ·{" "}
                    <span className="font-semibold text-neg">{qty(r.overBy, r.unit)} over</span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold text-neg">Not on the BOQ</span>
                    {r.asked > 0 && ` · already asked ${r.asked}`}
                  </>
                )}
              </div>
              <div className="mt-0.5 text-[11.5px] text-ink-400">
                {!projectId && (
                  <>
                    <Link href={`/projects/${r.project._id}`} className="link">
                      {r.project.name}
                    </Link>{" "}
                    ·{" "}
                  </>
                )}
                {r.createdBy?.name ?? "Someone"}, {shortDate(r.createdAt)} · needed by {shortDate(r.expectedDate)}
              </div>
            </div>
            {r.status === "rejected" ? (
              <div className="text-right">
                <Chip tone="red">Rejected</Chip>
                <div className="mt-1 text-[11.5px] text-ink-500">
                  {r.decidedBy?.name}
                  {r.decisionNote && `: ${r.decisionNote}`}
                </div>
              </div>
            ) : !canApprove ? (
              <Chip tone="amber">Waiting for approval</Chip>
            ) : rejecting === r._id ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  autoFocus
                  className="field !w-56 !py-1.5 !text-[12.5px]"
                  placeholder="Reason (optional)"
                  aria-label={`Reason for rejecting ${r.name}`}
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                />
                <Button size="sm" onClick={() => decide(r, "reject")} disabled={!!busy}>
                  {busy === r._id ? "Saving…" : "Reject request"}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setRejecting("")} disabled={!!busy}>
                  Back
                </Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!!busy}
                  onClick={() => {
                    setRejecting(r._id);
                    setReason("");
                  }}
                >
                  Reject
                </Button>
                <Button size="sm" onClick={() => decide(r, "approve")} disabled={!!busy}>
                  {busy === r._id ? "Saving…" : "Approve"}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
