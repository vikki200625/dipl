"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { DataTable, type Column } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/ui/status-badge";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormInput, FormTextarea } from "@/components/ui/form-field";
import { useFetch, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { ALL_PERMISSIONS, type Permission } from "@/config/permissions";

interface Role {
  _id: string;
  name: string;
  code: string;
  description?: string;
  permissions?: string[];
  isSystem?: boolean;
  createdAt: string;
}

// Group permissions by their resource prefix ("project.view" -> "project") for a readable checklist.
const PERMISSION_GROUPS = ALL_PERMISSIONS.reduce<Record<string, Permission[]>>((acc, p) => {
  const group = p.split(".")[0];
  (acc[group] ||= []).push(p);
  return acc;
}, {});

export default function RolesPage() {
  const canEdit = usePermission("role.edit");
  const [searchInput, setSearchInput] = useState("");
  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } =
    useFetch<Role>("/api/roles");
  const [editRole, setEditRole] = useState<Role | null>(null);
  const [form, setForm] = useState({ name: "", description: "", permissions: [] as string[] });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  function handleSearch() {
    setSearch(searchInput);
    setPage(1);
  }

  function openEdit(role: Role) {
    setEditRole(role);
    setSaveError("");
    setForm({
      name: role.name,
      description: role.description || "",
      permissions: role.permissions || [],
    });
  }

  function togglePermission(p: string) {
    setForm((f) => ({
      ...f,
      permissions: f.permissions.includes(p)
        ? f.permissions.filter((x) => x !== p)
        : [...f.permissions, p],
    }));
  }

  function toggleGroup(group: string, groupPermissions: string[]) {
    const allOn = groupPermissions.every((p) => form.permissions.includes(p));
    setForm((f) => ({
      ...f,
      permissions: allOn
        ? f.permissions.filter((p) => !groupPermissions.includes(p))
        : [...new Set([...f.permissions, ...groupPermissions])],
    }));
  }

  async function handleSave() {
    setSaveError("");
    if (!editRole || !form.name) return setSaveError("Name is required");
    setSaving(true);
    try {
      const res = await apiPatch(`/api/roles/${editRole._id}`, form);
      if (res.success === false) {
        setSaveError(res.error?.message ?? "Could not save the role");
        return;
      }
      setEditRole(null);
      refetch();
    } finally {
      setSaving(false);
    }
  }

  const columns: Column<Role>[] = [
    { key: "name", label: "Name" },
    { key: "code", label: "Code" },
    { key: "description", label: "Description" },
    {
      key: "permissions",
      label: "Permissions",
      render: (row) => {
        const count = Array.isArray(row.permissions)
          ? row.permissions.length
          : 0;
        return `${count} permissions`;
      },
    },
    {
      key: "isSystem",
      label: "System",
      render: (row) =>
        row.isSystem ? (
          <StatusBadge status="active" className="" />
        ) : (
          <span className="text-gray-400">—</span>
        ),
    },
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
    <div className="space-y-6">
      <PageHeader
        kicker="Administration · access"
        title="Roles & permissions"
        description="What each role can see and do across the system."
      />

      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Search roles..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            className="w-full border border-paper-300 bg-paper-50 py-2 pl-9 pr-3 text-[13.5px] text-ink-900 placeholder:text-ink-400 focus:border-ink-700 focus:outline-none"
          />
        </div>
      </div>

      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        emptyMessage="No roles found."
        onRowClick={canEdit ? openEdit : undefined}
        pagination={{ page, pages, total, onPageChange: setPage }}
      />

      <Modal
        open={!!editRole}
        onClose={() => setEditRole(null)}
        title={`Edit role · ${editRole?.code ?? ""}`}
        maxWidth="max-w-2xl"
      >
        {saveError && <p className="text-[13px] text-red-600">{saveError}</p>}
        <div className="space-y-4">
          <FormInput
            label="Name"
            required
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
          <FormTextarea
            label="Description"
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
          <div>
            <div className="text-[13px] font-medium text-ink-700 mb-1.5">Permissions</div>
            <div className="max-h-80 overflow-y-auto border border-paper-300 bg-paper-50 divide-y divide-paper-200">
              {Object.entries(PERMISSION_GROUPS).map(([group, perms]) => {
                const allOn = perms.every((p) => form.permissions.includes(p));
                return (
                  <div key={group} className="px-3 py-2.5">
                    <label className="flex items-center gap-2 text-[13px] font-semibold text-ink-900 capitalize cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allOn}
                        onChange={() => toggleGroup(group, perms)}
                        className="h-4 w-4 accent-ink-900"
                      />
                      {group.replace(/_/g, " ")}
                    </label>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 pl-6">
                      {perms.map((p) => (
                        <label key={p} className="flex items-center gap-1.5 text-[12.5px] text-ink-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={form.permissions.includes(p)}
                            onChange={() => togglePermission(p)}
                            className="h-3.5 w-3.5 accent-ink-900"
                          />
                          {p.split(".")[1]}
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setEditRole(null)}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
