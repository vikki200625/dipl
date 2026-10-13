/** Reads a required env var, or throws a clear error instead of silently falling back to anything. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Add it to .env.local (see .env.example) before starting the app.`);
  }
  return value;
}
