import { AuditLog } from "@/server/models/audit-log";

interface AuditEntry {
  userId: string;
  action: string;
  module: string;
  recordId?: string;
  previousValue?: Record<string, unknown>;
  newValue?: Record<string, unknown>;
}

/** Records that a password changed without ever keeping it, or its hash. */
export function withoutSecrets<T extends Record<string, unknown> | undefined>(value: T): T {
  if (!value || typeof value !== "object" || !("password" in value)) return value;
  return { ...value, password: "[changed]" };
}

export async function createAuditLog(entry: AuditEntry) {
  try {
    await AuditLog.create({
      user: entry.userId,
      action: entry.action,
      module: entry.module,
      recordId: entry.recordId,
      previousValue: withoutSecrets(entry.previousValue),
      newValue: withoutSecrets(entry.newValue),
    });
  } catch {
    console.error("Failed to create audit log");
  }
}
