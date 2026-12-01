"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormInput } from "@/components/ui/form-field";

/** Deletes through the soft-delete API after capturing who authorised it. */
export function DeleteButton({
  endpoint,
  label,
  redirectTo,
  onDeleted,
}: {
  endpoint: string;
  label: string;
  redirectTo?: string;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [approvedBy, setApprovedBy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    if (!approvedBy.trim()) return setError("Enter the name of the person giving permission.");
    setBusy(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvedBy: approvedBy.trim() }),
      });
      const json = await res.json().catch(() => ({ success: false, error: { message: "Could not delete" } }));
      if (!json.success) {
        setError(json.error?.message ?? "Could not delete.");
        return;
      }
      setOpen(false);
      onDeleted?.();
      if (redirectTo) router.push(redirectTo);
    } catch {
      setError("Network error — could not delete.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Trash2 className="h-4 w-4" /> Delete
      </Button>
      <Modal open={open} onClose={() => !busy && setOpen(false)} title="Delete record" maxWidth="max-w-lg">
        <div className="space-y-4">
          <p className="text-[13px] text-ink-600">
            <span className="font-medium text-ink-900">{label}</span> will be moved to Deleted items. You can restore it
            within 30 days.
          </p>
          <FormInput
            label="Who is giving permission?"
            required
            value={approvedBy}
            onChange={(e) => setApprovedBy(e.target.value)}
            placeholder="e.g. Vikram sir"
          />
          {error && <p className="text-[13px] text-neg">{error}</p>}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={confirm} disabled={busy}>{busy ? "Deleting…" : "Delete"}</Button>
        </div>
      </Modal>
    </>
  );
}
