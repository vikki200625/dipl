"use client";

import { useEffect, useState } from "react";
import { Plus, Search } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Modal } from "@/components/ui/modal";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { StatusBadge } from "@/components/ui/status-badge";
import { useFetch, apiFetch, apiPost, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";

interface RoleOption {
  _id: string;
  name: string;
  code: string;
}

interface ProjectOption {
  _id: string;
  projectId: string;
  name: string;
}

interface User {
  _id: string;
  name: string;
  email: string;
  phone?: string;
  department?: string;
  role?: RoleOption | null;
  assignedProjects?: string[];
  isActive: boolean;
  createdAt: string;
}

const emptyForm = {
  name: "",
  email: "",
  password: "",
  phone: "",
  department: "",
  role: "",
  assignedProjects: [] as string[],
  isActive: true,
};

export default function UsersPage() {
  const canCreate = usePermission("user.create");
  const canEdit = usePermission("user.edit");
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const { data, loading, error, page, pages, total, setPage, setSearch, refetch } =
    useFetch<User>("/api/users");

  useEffect(() => {
    apiFetch("/api/roles?limit=100&sort=name").then((j) => j.success && setRoles(j.data));
    apiFetch("/api/projects?limit=200&sort=name").then((j) => j.success && setProjects(j.data));
  }, []);

  const roleCode = roles.find((r) => r._id === form.role)?.code;
  const isProjectManager = roleCode === "PROJECT_MANAGER";

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  function toggleProject(id: string) {
    setForm((f) => ({
      ...f,
      assignedProjects: f.assignedProjects.includes(id)
        ? f.assignedProjects.filter((p) => p !== id)
        : [...f.assignedProjects, id],
    }));
  }

  function openCreate() {
    setForm(emptyForm);
    setEditId(null);
    setSaveError("");
    setModalOpen(true);
  }

  function openEdit(u: User) {
    setForm({
      name: u.name,
      email: u.email,
      password: "",
      phone: u.phone || "",
      department: u.department || "",
      role: u.role?._id || "",
      assignedProjects: u.assignedProjects || [],
      isActive: u.isActive,
    });
    setEditId(u._id);
    setSaveError("");
    setModalOpen(true);
  }

  async function handleSave() {
    setSaveError("");
    if (!form.name || !form.email) return setSaveError("Name and email are required");
    if ((!editId || form.password) && form.password.length > 0 && form.password.length < 8)
      return setSaveError("Password must be at least 8 characters");
    if (!editId && !form.password) return setSaveError("Password is required");
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        ...form,
        assignedProjects: isProjectManager ? form.assignedProjects : [],
      };
      if (editId) {
        // Don't send empty password on edit
        if (!payload.password) delete payload.password;
      }
      const res = editId ? await apiPatch(`/api/users/${editId}`, payload) : await apiPost("/api/users", payload);
      if (res.success === false) {
        setSaveError(res.error?.message ?? "Could not save the user");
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

  const columns: Column<User>[] = [
    { key: "name", label: "Name" },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "department", label: "Department" },
    {
      key: "role",
      label: "Role",
      render: (row) => (row.role ? row.role.name : <span className="text-ink-400">—</span>),
    },
    {
      key: "assignedProjects",
      label: "Projects allotted",
      render: (row) => {
        if (row.role?.code !== "PROJECT_MANAGER") return <span className="text-ink-400">—</span>;
        const names = (row.assignedProjects || []).map(
          (id) => projects.find((p) => p._id === id)?.projectId || null
        ).filter(Boolean);
        if (names.length === 0) return <span className="text-ink-400">None yet</span>;
        return (
          <div className="flex flex-wrap gap-1">
            {names.map((n) => (
              <span key={n} className="px-1.5 py-0.5 text-[11px] font-mono bg-paper-200 text-ink-700">
                {n}
              </span>
            ))}
          </div>
        );
      },
    },
    {
      key: "isActive",
      label: "Status",
      render: (row) => (
        <StatusBadge status={row.isActive ? "active" : "inactive"} />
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
        title="Users"
        description="People who can sign in, and the role each one carries."
        actions={
          canCreate && (
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" /> Add User
            </Button>
          )
        }
      />

      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Search users..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            className="w-full border border-paper-300 bg-paper-50 py-2 pl-9 pr-3 text-[13.5px] text-ink-900 placeholder:text-ink-400 focus:border-ink-700 focus:outline-none"
          />
        </div>
        <Button variant="secondary" onClick={handleSearch}>
          Search
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        emptyMessage={canCreate ? "No users found. Click 'Add User' to create one." : "No users found."}
        onRowClick={canEdit ? openEdit : undefined}
        pagination={{ page, pages, total, onPageChange: setPage }}
      />

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editId ? "Edit User" : "Add User"}
        maxWidth="max-w-lg"
      >
        {saveError && <p className="mb-1 text-[13px] text-red-600">{saveError}</p>}
        <div className="space-y-4">
          <FormInput
            label="Name"
            required
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
          />
          <FormInput
            label="Email"
            type="email"
            required
            value={form.email}
            onChange={(e) => set("email", e.target.value)}
          />
          {!editId && (
            <FormInput
              label="Password"
              type="password"
              required
              value={form.password}
              onChange={(e) => set("password", e.target.value)}
            />
          )}
          <FormInput
            label="Phone"
            value={form.phone}
            onChange={(e) => set("phone", e.target.value)}
          />
          <FormInput
            label="Department"
            value={form.department}
            onChange={(e) => set("department", e.target.value)}
          />
          <FormSelect
            label="Role"
            value={form.role}
            onChange={(e) => set("role", e.target.value)}
          >
            <option value="">Select a role</option>
            {roles.map((r) => (
              <option key={r._id} value={r._id}>
                {r.name}
              </option>
            ))}
          </FormSelect>
          {isProjectManager && (
            <div>
              <div className="text-[13px] font-medium text-ink-700 mb-1.5">
                Projects this manager can see
              </div>
              <div className="max-h-48 overflow-y-auto border border-paper-300 bg-paper-50 divide-y divide-paper-200">
                {projects.length === 0 && (
                  <div className="px-3 py-2.5 text-[13px] text-ink-400">No projects yet.</div>
                )}
                {projects.map((p) => (
                  <label
                    key={p._id}
                    className="flex items-center gap-2 px-3 py-2 text-[13px] text-ink-800 hover:bg-paper-100 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={form.assignedProjects.includes(p._id)}
                      onChange={() => toggleProject(p._id)}
                      className="h-4 w-4 accent-ink-900"
                    />
                    <span className="font-mono text-[11px] text-ink-400">{p.projectId}</span>
                    <span className="truncate">{p.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => set("isActive", e.target.checked)}
              className="h-4 w-4 accent-ink-900"
            />
            Active
          </label>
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
    </div>
  );
}
