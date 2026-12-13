"use client";

import { useState, useEffect, useCallback } from "react";

interface UseFetchResult<T> {
  data: T[];
  total: number;
  pages: number;
  loading: boolean;
  error: string | null;
  page: number;
  setPage: (p: number) => void;
  search: string;
  setSearch: (s: string) => void;
  refetch: () => void;
}

export function useFetch<T>(
  url: string,
  extraParams?: Record<string, string>
): UseFetchResult<T> {
  const [data, setData] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");

  // Call sites often pass an inline object literal as extraParams. Depending on the
  // object itself would recreate fetchData on every render, so depend on its value.
  const paramsKey = JSON.stringify(extraParams);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: "20" });
      if (search) params.set("search", search);
      const extra: Record<string, string> | undefined = paramsKey ? JSON.parse(paramsKey) : undefined;
      if (extra) {
        for (const [k, v] of Object.entries(extra)) {
          if (v) params.set(k, v);
        }
      }

      const res = await fetch(`${url}?${params}`);
      const json = await safeJson(res);

      if (json.success !== false) {
        setData(json.data || []);
        setTotal(json.pagination?.total || 0);
        setPages(json.pagination?.pages || 0);
      } else {
        setError(json.error?.message || "Failed to load data");
      }
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  }, [url, page, search, paramsKey]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return { data, total, pages, loading, error, page, setPage, search, setSearch, refetch: fetchData };
}

/**
 * Parse a fetch Response as JSON, tolerating empty or non-JSON bodies
 * (e.g. a server crash, an auth redirect, a proxy error page) instead of
 * throwing "Unexpected end of JSON input" straight into the caller.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function safeJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) {
    return {
      success: false,
      error: {
        code: "EMPTY_RESPONSE",
        message: res.ok
          ? "The server returned an empty response."
          : `Request failed (${res.status} ${res.statusText || ""}).`.trim(),
      },
    };
  }
  try {
    return JSON.parse(text);
  } catch {
    return {
      success: false,
      error: { code: "INVALID_RESPONSE", message: `Unexpected response from server (${res.status}).` },
    };
  }
}

export async function apiPost(url: string, data: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return safeJson(res);
}

export async function apiPatch(url: string, data: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return safeJson(res);
}

export async function apiPut(url: string, data: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return safeJson(res);
}

export async function apiDelete(url: string) {
  const res = await fetch(url, { method: "DELETE" });
  return safeJson(res);
}

export async function apiFetch(url: string) {
  const res = await fetch(url);
  return safeJson(res);
}

/**
 * Fetches every page of a paginated list endpoint and returns one
 * `{ success, data }` result like apiFetch. List endpoints cap `limit`
 * server-side (500), so a single `limit=500` fetch silently drops every row
 * past the cap — catalogue pickers that search client-side need all pages.
 * The URL must not already carry limit/page params; this drives pagination.
 */
export async function apiFetchAll(url: string, pageSize = 500) {
  const sep = url.includes("?") ? "&" : "?";
  const first = await apiFetch(`${url}${sep}limit=${pageSize}&page=1`);
  if (first.success === false || !first.data) return first;
  const pages: number = first.pagination?.pages ?? 1;
  if (pages <= 1) return first;
  const rest = await Promise.all(
    Array.from({ length: pages - 1 }, (_, i) => apiFetch(`${url}${sep}limit=${pageSize}&page=${i + 2}`)),
  );
  return { success: true, data: [first, ...rest].flatMap((j) => (j.success ? j.data : [])) };
}
