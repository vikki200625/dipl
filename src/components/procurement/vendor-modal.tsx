"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormInput } from "@/components/ui/form-field";
import { apiPost } from "@/hooks/use-api";

export interface NewVendor {
  _id: string;
  vendorName: string;
  contactPerson: string;
  phone: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  gst?: string;
  paymentTerms?: string;
}

const empty = {
  vendorName: "",
  contactPerson: "",
  phone: "",
  email: "",
  gst: "",
  paymentTerms: "",
  address: "",
  city: "",
  state: "",
};

/** Quick "add vendor" dialog, used from the new-order page and from a project's purchase orders. */
export function VendorModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (vendor: NewVendor) => void;
}) {
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (field: keyof typeof empty, value: string) => setForm((f) => ({ ...f, [field]: value }));

  function close() {
    if (saving) return;
    setForm(empty);
    setError("");
    onClose();
  }

  async function save() {
    if (!form.vendorName.trim() || !form.contactPerson.trim() || !form.phone.trim()) {
      setError("Vendor name, contact person and phone are required.");
      return;
    }
    setSaving(true);
    setError("");
    const res = await apiPost("/api/vendors", form);
    setSaving(false);
    if (res.success === false) {
      setError(res.error?.message ?? "Could not add the vendor.");
      return;
    }
    onCreated(res.data as NewVendor);
    setForm(empty);
    onClose();
  }

  return (
    <Modal open={open} onClose={close} title="Add vendor" maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormInput label="Vendor name" required value={form.vendorName} onChange={(e) => set("vendorName", e.target.value)} className="sm:col-span-2" />
          <FormInput label="Contact person" required value={form.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} />
          <FormInput label="Phone" required value={form.phone} onChange={(e) => set("phone", e.target.value)} />
          <FormInput label="Email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
          <FormInput label="GSTN" value={form.gst} onChange={(e) => set("gst", e.target.value)} />
          <FormInput label="Address" value={form.address} onChange={(e) => set("address", e.target.value)} className="sm:col-span-2" />
          <FormInput label="City" value={form.city} onChange={(e) => set("city", e.target.value)} />
          <FormInput label="State" value={form.state} onChange={(e) => set("state", e.target.value)} />
          <FormInput label="Payment terms" value={form.paymentTerms} onChange={(e) => set("paymentTerms", e.target.value)} className="sm:col-span-2" />
        </div>
        {error && <p className="text-[13px] text-neg">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving ? "Adding…" : "Add vendor"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
