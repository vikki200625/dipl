"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { Building2, Plus, Search, Store } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Modal } from "@/components/ui/modal";
import { FormInput, FormSelect, FormTextarea } from "@/components/ui/form-field";
import { useFetch, apiPost, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { VendorDetailModal } from "@/components/procurement/vendor-detail-modal";

interface Customer {
  _id: string;
  companyName: string;
  contactPerson: string;
  phone: string;
  email?: string;
  city?: string;
  state?: string;
  customerType?: string;
  gst?: string;
  address?: string;
  notes?: string;
  createdAt: string;
}

interface Vendor {
  _id: string;
  vendorName: string;
  contactPerson: string;
  phone: string;
  email?: string;
  city?: string;
  state?: string;
  gst?: string;
  productsSupplied?: string;
  paymentTerms?: string;
  address?: string;
  notes?: string;
  createdAt: string;
}

const emptyCustomerForm = {
  companyName: "",
  contactPerson: "",
  phone: "",
  email: "",
  city: "",
  state: "",
  customerType: "",
  gst: "",
  address: "",
  notes: "",
};

const emptyVendorForm = {
  vendorName: "",
  contactPerson: "",
  phone: "",
  email: "",
  city: "",
  state: "",
  gst: "",
  productsSupplied: "",
  paymentTerms: "",
  address: "",
  notes: "",
};

type ContactType = "customer" | "vendor";

function CustomersPanel() {
  const canCreate = usePermission("customer.create");
  const canEdit = usePermission("customer.edit");
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyCustomerForm);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } = useFetch<Customer>("/api/customers");

  const set = (field: string, value: string) => setForm((f) => ({ ...f, [field]: value }));

  function openCreate() {
    setForm(emptyCustomerForm);
    setEditId(null);
    setSaveError("");
    setModalOpen(true);
  }

  function openEdit(c: Customer) {
    setForm({
      companyName: c.companyName,
      contactPerson: c.contactPerson,
      phone: c.phone,
      email: c.email || "",
      city: c.city || "",
      state: c.state || "",
      customerType: c.customerType || "",
      gst: c.gst || "",
      address: c.address || "",
      notes: c.notes || "",
    });
    setEditId(c._id);
    setSaveError("");
    setModalOpen(true);
  }

  async function handleSave() {
    setSaveError("");
    if (!form.companyName || !form.contactPerson || !form.phone) return setSaveError("Fill in the required fields");
    setSaving(true);
    try {
      const res = editId ? await apiPatch(`/api/customers/${editId}`, form) : await apiPost("/api/customers", form);
      if (res.success === false) {
        setSaveError(res.error?.message ?? "Could not save the customer");
        return;
      }
      setModalOpen(false);
      refetch();
    } finally {
      setSaving(false);
    }
  }

  function handleSearch() {
    setSearch(searchInput);
    setPage(1);
  }

  const columns: Column<Customer>[] = [
    { key: "companyName", label: "Company" },
    { key: "contactPerson", label: "Contact Person" },
    { key: "phone", label: "Phone" },
    { key: "email", label: "Email" },
    { key: "city", label: "City" },
    { key: "customerType", label: "Type" },
    {
      key: "actions",
      label: "",
      render: (row) => canEdit && (
        <Button variant="ghost" size="sm" onClick={() => openEdit(row)}>
          Edit
        </Button>
      ),
    },
  ];

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Search customers…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            className="w-full border border-paper-300 bg-paper-50 py-2 pl-9 pr-3 text-[13.5px] text-ink-900 placeholder:text-ink-400 focus:border-ink-700 focus:outline-none"
          />
        </div>
        <Button variant="secondary" onClick={handleSearch}>
          Search
        </Button>
        {canCreate && (
          <Button onClick={openCreate}>
            <Plus className="h-4 w-4" /> Add Customer
          </Button>
        )}
      </div>

      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        emptyMessage="No customers found. Click 'Add Customer' to create one."
        pagination={{ page, pages, total, onPageChange: setPage }}
      />

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editId ? "Edit Customer" : "Add Customer"} maxWidth="max-w-2xl">
        {saveError && <p className="mb-3 text-[13px] text-red-600">{saveError}</p>}
        <div className="grid grid-cols-2 gap-4">
          <FormInput label="Company Name" required value={form.companyName} onChange={(e) => set("companyName", e.target.value)} />
          <FormInput label="Contact Person" required value={form.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} />
          <FormInput label="Phone" required value={form.phone} onChange={(e) => set("phone", e.target.value)} />
          <FormInput label="Email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
          <FormInput label="City" value={form.city} onChange={(e) => set("city", e.target.value)} />
          <FormInput label="State" value={form.state} onChange={(e) => set("state", e.target.value)} />
          <FormSelect label="Customer Type" value={form.customerType} onChange={(e) => set("customerType", e.target.value)}>
            <option value="">Select type</option>
            <option value="Developer">Developer</option>
            <option value="Commercial">Commercial</option>
            <option value="Industrial">Industrial</option>
            <option value="Residential">Residential</option>
            <option value="Government">Government</option>
            <option value="Other">Other</option>
          </FormSelect>
          <FormInput label="GST Number" value={form.gst} onChange={(e) => set("gst", e.target.value)} />
          <FormInput label="Address" value={form.address} onChange={(e) => set("address", e.target.value)} className="col-span-2" />
          <FormTextarea label="Notes" value={form.notes} onChange={(e) => set("notes", e.target.value)} className="col-span-2" />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setModalOpen(false)}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : editId ? "Update" : "Create"}
          </Button>
        </div>
      </Modal>
    </>
  );
}

function VendorsPanel() {
  const canCreate = usePermission("vendor.create");
  const canEdit = usePermission("vendor.edit");
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyVendorForm);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } = useFetch<Vendor>("/api/vendors");

  const set = (field: string, value: string) => setForm((f) => ({ ...f, [field]: value }));

  function openCreate() {
    setForm(emptyVendorForm);
    setEditId(null);
    setSaveError("");
    setModalOpen(true);
  }

  function openEdit(v: Vendor) {
    setForm({
      vendorName: v.vendorName,
      contactPerson: v.contactPerson,
      phone: v.phone,
      email: v.email || "",
      city: v.city || "",
      state: v.state || "",
      gst: v.gst || "",
      productsSupplied: v.productsSupplied || "",
      paymentTerms: v.paymentTerms || "",
      address: v.address || "",
      notes: v.notes || "",
    });
    setEditId(v._id);
    setSaveError("");
    setModalOpen(true);
  }

  async function handleSave() {
    setSaveError("");
    if (!form.vendorName || !form.contactPerson || !form.phone) return setSaveError("Fill in the required fields");
    setSaving(true);
    try {
      const res = editId ? await apiPatch(`/api/vendors/${editId}`, form) : await apiPost("/api/vendors", form);
      if (res.success === false) {
        setSaveError(res.error?.message ?? "Could not save the vendor");
        return;
      }
      setModalOpen(false);
      refetch();
    } finally {
      setSaving(false);
    }
  }

  function handleSearch() {
    setSearch(searchInput);
    setPage(1);
  }

  const columns: Column<Vendor>[] = [
    { key: "vendorName", label: "Vendor Name" },
    { key: "contactPerson", label: "Contact Person" },
    { key: "phone", label: "Phone" },
    { key: "email", label: "Email" },
    { key: "city", label: "City" },
    { key: "paymentTerms", label: "Payment Terms" },
    {
      key: "actions",
      label: "",
      render: (row) => canEdit && (
        <Button
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            openEdit(row);
          }}
        >
          Edit
        </Button>
      ),
    },
  ];

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Search vendors…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            className="w-full border border-paper-300 bg-paper-50 py-2 pl-9 pr-3 text-[13.5px] text-ink-900 placeholder:text-ink-400 focus:border-ink-700 focus:outline-none"
          />
        </div>
        <Button variant="secondary" onClick={handleSearch}>
          Search
        </Button>
        {canCreate && (
          <Button onClick={openCreate}>
            <Plus className="h-4 w-4" /> Add Vendor
          </Button>
        )}
      </div>

      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        onRowClick={(row) => setDetailId(row._id)}
        emptyMessage="No vendors found. Click 'Add Vendor' to create one."
        pagination={{ page, pages, total, onPageChange: setPage }}
      />

      <VendorDetailModal vendorId={detailId} onClose={() => setDetailId(null)} />

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editId ? "Edit Vendor" : "Add Vendor"} maxWidth="max-w-2xl">
        {saveError && <p className="mb-3 text-[13px] text-red-600">{saveError}</p>}
        <div className="grid grid-cols-2 gap-4">
          <FormInput label="Vendor Name" required value={form.vendorName} onChange={(e) => set("vendorName", e.target.value)} />
          <FormInput label="Contact Person" required value={form.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} />
          <FormInput label="Phone" required value={form.phone} onChange={(e) => set("phone", e.target.value)} />
          <FormInput label="Email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
          <FormInput label="City" value={form.city} onChange={(e) => set("city", e.target.value)} />
          <FormInput label="State" value={form.state} onChange={(e) => set("state", e.target.value)} />
          <FormInput label="GST Number" value={form.gst} onChange={(e) => set("gst", e.target.value)} />
          <FormSelect label="Payment Terms" value={form.paymentTerms} onChange={(e) => set("paymentTerms", e.target.value)}>
            <option value="">Select terms</option>
            <option value="Net 30">Net 30</option>
            <option value="Net 45">Net 45</option>
            <option value="Net 60">Net 60</option>
            <option value="Advance">Advance</option>
            <option value="COD">COD</option>
          </FormSelect>
          <FormInput label="Products Supplied" value={form.productsSupplied} onChange={(e) => set("productsSupplied", e.target.value)} className="col-span-2" />
          <FormInput label="Address" value={form.address} onChange={(e) => set("address", e.target.value)} className="col-span-2" />
          <FormTextarea label="Notes" value={form.notes} onChange={(e) => set("notes", e.target.value)} className="col-span-2" />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setModalOpen(false)}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : editId ? "Update" : "Create"}
          </Button>
        </div>
      </Modal>
    </>
  );
}

export default function ContactsPage() {
  const canSeeCustomers = usePermission("customer.view");
  const canSeeVendors = usePermission("vendor.view");
  const [type, setType] = useState<ContactType>(canSeeCustomers ? "customer" : "vendor");

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="People · contacts"
        title="Contacts"
        description="Customers and vendors — every company and the person to call there, in one place."
      />

      <div className="inline-flex border border-paper-300 bg-paper-50 p-1">
        {canSeeCustomers && (
          <button
            type="button"
            onClick={() => setType("customer")}
            className={clsx(
              "inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium transition-colors",
              type === "customer" ? "bg-ink-900 text-paper-50" : "text-ink-600 hover:text-ink-900"
            )}
          >
            <Building2 className="h-3.5 w-3.5" /> Customers
          </button>
        )}
        {canSeeVendors && (
          <button
            type="button"
            onClick={() => setType("vendor")}
            className={clsx(
              "inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium transition-colors",
              type === "vendor" ? "bg-ink-900 text-paper-50" : "text-ink-600 hover:text-ink-900"
            )}
          >
            <Store className="h-3.5 w-3.5" /> Vendors
          </button>
        )}
      </div>

      {type === "customer" && canSeeCustomers && <CustomersPanel />}
      {type === "vendor" && canSeeVendors && <VendorsPanel />}
      {!canSeeCustomers && !canSeeVendors && (
        <p className="text-[13px] text-ink-400">You don&apos;t have access to customers or vendors.</p>
      )}
    </div>
  );
}
