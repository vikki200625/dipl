import mongoose from "mongoose";
import { requireEnv } from "../lib/env";
import { DEFAULT_ROLE_PERMISSIONS } from "../config/permissions";

const MONGODB_URI = requireEnv("MONGODB_URI");

/**
 * Brings the four built-in roles in line with DEFAULT_ROLE_PERMISSIONS (src/config/permissions.ts),
 * the one place their permissions are written down. Roles nobody uses any more are deleted; a role
 * that still has users is left alone and listed, so an admin can move those people deliberately.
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

  await upsertRole("ADMIN", "Admin", "Full system access", DEFAULT_ROLE_PERMISSIONS.ADMIN);
  await upsertRole("PROJECT_MANAGER", "Project Manager", "Their assigned projects: view, edit, raise requirements, confirm arrivals, transfer material", DEFAULT_ROLE_PERMISSIONS.PROJECT_MANAGER);
  await upsertRole("PROCUREMENT", "Procurement", "Projects, inventory, GRN, procurement, profitability and reports", DEFAULT_ROLE_PERMISSIONS.PROCUREMENT);
  await upsertRole("TEAM", "Team", "Operational access under the CEO", DEFAULT_ROLE_PERMISSIONS.TEAM);

  const KEEP = ["ADMIN", "PROJECT_MANAGER", "PROCUREMENT", "TEAM"];
  const stray = await roles.find({ code: { $nin: KEEP } }).toArray();
  if (stray.length === 0) {
    console.log("\nNo other roles found — already down to the four built-in roles.");
  } else {
    for (const role of stray) {
      const count = await users.countDocuments({ role: role._id });
      if (count > 0) {
        console.log(`  Kept role "${role.name}" (${role.code}): ${count} user(s) still on it. Give them another role, then run this again.`);
        continue;
      }
      await roles.deleteOne({ _id: role._id });
      console.log(`  Deleted unused role "${role.name}" (${role.code})`);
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
