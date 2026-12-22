import mongoose from "mongoose";
import { requireEnv } from "../lib/env";

const MONGODB_URI = requireEnv("MONGODB_URI");

const ALL_PERMISSIONS = [
  "dashboard.view", "project.view", "project.create", "project.edit", "project.delete",
  "project.manage_team", "site.view", "site.create", "site.edit", "site.delete", "site.visit",
  "task.view", "task.create", "task.edit", "task.assign", "task.delete",
  "inventory.view", "inventory.create", "inventory.edit", "inventory.issue", "inventory.receive",
  "inventory.transfer", "inventory.adjust", "product.view", "product.create", "product.edit",
  "product.delete", "warehouse.view", "warehouse.create", "warehouse.edit",
  "purchase_request.view", "purchase_request.create", "purchase_request.approve",
  "purchase_order.view", "purchase_order.create", "purchase_order.approve", "purchase_order.delete",
  "recycle.view", "recycle.restore",
  "goods_receipt.view", "goods_receipt.create",
  "service.view", "service.create", "service.assign", "service.complete",
  "customer.view", "customer.create", "customer.edit",
  "vendor.view", "vendor.create", "vendor.edit",
  "employee.view", "employee.create", "employee.edit",
  "document.view", "document.upload", "document.delete",
  "report.view", "report.export",
  "user.view", "user.create", "user.edit", "user.delete",
  "role.view", "role.create", "role.edit",
  "audit.view", "settings.view", "settings.edit", "notification.view",
];

/**
 * Collapses the Roles collection down to just Admin + Project Manager.
 * Any user sitting on a role being removed is moved onto Admin first, so nobody
 * is locked out, then the stray role documents are deleted.
 */
async function sync() {
  console.log("Connecting to MongoDB...");
  await mongoose.connect(MONGODB_URI);
  console.log("Connected.\n");

  const db = mongoose.connection.db!;
  const roles = db.collection("roles");
  const users = db.collection("users");

  async function upsertRole(code: string, name: string, description: string, permissions: string[]) {
    const existing = await roles.findOne({ code });
    if (existing) {
      await roles.updateOne({ _id: existing._id }, { $set: { name, description, permissions, isSystem: true, isDeleted: false, updatedAt: new Date() } });
      console.log(`Updated role ${code} (${permissions.length} permissions)`);
      return existing._id;
    }
    const inserted = await roles.insertOne({ name, code, description, permissions, isSystem: true, isDeleted: false, createdAt: new Date(), updatedAt: new Date() });
    console.log(`Created role ${code} (${permissions.length} permissions)`);
    return inserted.insertedId;
  }

  const adminId = await upsertRole("ADMIN", "Admin", "Full system access", ALL_PERMISSIONS);
  await upsertRole("PROJECT_MANAGER", "Project Manager", "Their assigned projects: view, edit, raise requirements, confirm arrivals, transfer material", ["project.view", "project.edit", "purchase_request.create", "inventory.transfer"]);
  await upsertRole("PROCUREMENT", "Procurement", "Projects, inventory, GRN, procurement, profitability and reports", [
    "project.view",
    "inventory.view",
    "goods_receipt.view",
    "purchase_order.view",
    "purchase_order.create",
    "product.view",
    "report.view",
  ]);

  await upsertRole("TEAM", "Team", "Operational access under the CEO", [
    "dashboard.view", "project.view", "project.delete",
    "inventory.view", "inventory.create", "inventory.edit", "inventory.issue", "inventory.receive", "inventory.adjust",
    "product.view", "product.create", "product.edit",
    "purchase_request.view", "purchase_request.create",
    "purchase_order.view", "purchase_order.create", "purchase_order.delete",
    "goods_receipt.view", "goods_receipt.create",
    "recycle.view", "recycle.restore", "notification.view",
    "site.view", "site.visit", "task.view", "task.create", "task.edit",
    "service.view", "service.create", "service.assign", "service.complete",
    "report.view", "report.export", "document.view", "document.upload",
    "customer.view", "vendor.view", "employee.view",
  ]);

  const KEEP = ["ADMIN", "PROJECT_MANAGER", "PROCUREMENT", "TEAM"];
  const stray = await roles.find({ code: { $nin: KEEP } }).toArray();
  if (stray.length === 0) {
    console.log("\nNo other roles found — already down to Admin + Project Manager + Procurement.");
  } else {
    console.log(`\nFound ${stray.length} role(s) to remove: ${stray.map((r) => r.code).join(", ")}`);
    for (const role of stray) {
      const affected = await users.find({ role: role._id }).toArray();
      if (affected.length > 0) {
        await users.updateMany({ role: role._id }, { $set: { role: adminId } });
        console.log(`  Moved ${affected.length} user(s) off "${role.name}" onto Admin: ${affected.map((u) => u.email).join(", ")}`);
      }
      await roles.deleteOne({ _id: role._id });
      console.log(`  Deleted role "${role.name}" (${role.code})`);
    }
  }

  const remaining = await roles.find({}).project({ name: 1, code: 1, permissions: 1 }).toArray();
  console.log("\nRoles now in the database:");
  for (const r of remaining) console.log(`  - ${r.name} (${r.code}) — ${r.permissions?.length ?? 0} permissions`);

  await mongoose.disconnect();
  process.exit(0);
}

sync().catch((err) => {
  console.error("Role sync failed:", err);
  process.exit(1);
});
