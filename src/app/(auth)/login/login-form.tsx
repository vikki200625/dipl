"use client";

import { useState } from "react";
import { signIn, getSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { getHomeHref } from "@/config/navigation";
import { Eye, EyeOff } from "lucide-react";

export function LoginForm() {
  const callback = useSearchParams().get("callbackUrl") || "/app";
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const result = await signIn("credentials", { identifier, password, redirect: false });
      if (result?.error) {
        setError("Those credentials are not recognised.");
        setLoading(false);
        return;
      }
      let target = /^\/(?![/\\])/.test(callback) ? callback : "/app";
      if (target === "/app") {
        const session = await getSession();
        target = getHomeHref(session?.user?.role, session?.user?.permissions ?? []);
      }
      // A full page load, and the button stays on "Signing in…" until it happens. Resetting it here
      // made a slow first load look like a failed login, so people clicked again.
      window.location.replace(target);
    } catch {
      setError("Could not reach the server. Please try again.");
      setLoading(false);
    }
  }

  const inputCls =
    "mt-1.5 w-full border border-paper-300 bg-paper-50 px-3 py-3 text-[16px] lg:text-[14px] text-ink-900 outline-none placeholder:text-ink-400 focus:border-ink-700";

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="admin-id" className="label">
          Administrator ID or email
        </label>
        <input
          id="admin-id"
          autoComplete="username"
          required
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          className={inputCls}
          placeholder="admin"
        />
      </div>
      <div>
        <label htmlFor="admin-pass" className="label">
          Password
        </label>
        <div className="relative">
          <input
            id="admin-pass"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`${inputCls} pr-12 block`}
            placeholder="••••••••"
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            className="absolute inset-y-0 right-0 grid w-12 place-items-center text-ink-400 hover:text-ink-900"
            aria-label={showPassword ? "Hide password" : "Show password"}
          >
            {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
          </button>
        </div>
      </div>
      {error && <p className="text-[13px] text-neg">{error}</p>}
      <button
        type="submit"
        disabled={loading}
        className="btn-primary w-full justify-center py-2.5 disabled:opacity-60"
      >
        {loading ? "Signing in…" : "Enter control room"}
      </button>
    </form>
  );
}
