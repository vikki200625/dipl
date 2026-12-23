# Role-Based Access Control

The permission list and each built-in role's defaults live in `src/config/permissions.ts`.
The database holds the live copy, edited under Administration > Roles & permissions.

## Built-in roles

| Role | Code | Access |
|------|------|--------|
| Admin (CEO) | `ADMIN` | Everything. Always keeps every permission. |
| Team | `TEAM` | Day-to-day operations. No users, roles, settings or audit trail. |
| Procurement | `PROCUREMENT` | Raises purchase orders; otherwise view-only. |
| Project Manager | `PROJECT_MANAGER` | Only the projects assigned to them. |

Custom roles can be added. They can't reuse a built-in code.

## Rules that go by role, not by permission

- **Project Manager** sees only assigned projects, and no money at all: no rates, values, costs or totals.
  Any route they can reach must return its data through `presentFor` (`project-access.ts`). They can't change the BOQ or expected materials.
- **Project reports** are never available to Project Managers or Procurement.
- **Requests over or outside the BOQ** are approved or declined by Team and Admin only.
- **Deleting projects and purchase orders, and the recycle bin,** need the permission and the Team or Admin role.
- **Menu pages** for Team, Procurement and Project Manager are limited to `ROLE_PAGE_ALLOWLIST` in
  `src/config/navigation.ts`.

## Enforcement

1. Every API route checks the session and its permission. This is the real protection.
2. `MainContainer` shows "no access" for pages the person can't open (`canOpenPage`).
3. Components hide buttons with `usePermission`.

Role, permissions and assigned projects are re-read from the database on every request, so changes
apply immediately. Deactivating someone or changing their password ends their existing sessions.
