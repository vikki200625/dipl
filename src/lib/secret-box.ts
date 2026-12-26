import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { requireEnv } from "@/lib/env";

/**
 * Encrypts secrets kept in the database (AES-256-GCM), so a copy of the database alone does not reveal them.
 * The key is derived from AUTH_SECRET; if that changes, saved secrets can no longer be opened and must be entered again.
 * `purpose` is bound into the result: a value sealed for one purpose does not open for another.
 */
const keyBytes = () => Buffer.from(hkdfSync("sha256", requireEnv("AUTH_SECRET"), "dipl", "stored-secrets-v1", 32));

export function seal(plain: string, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(), iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** The secret, or null when it was altered or sealed with a different AUTH_SECRET. */
export function open(sealed: string, purpose: string): string | null {
  try {
    const [version, iv, tag, body] = sealed.split(".");
    if (version !== "v1") return null;
    const decipher = createDecipheriv("aes-256-gcm", keyBytes(), Buffer.from(iv, "base64url"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
