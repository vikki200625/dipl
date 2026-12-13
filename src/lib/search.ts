/**
 * Client-side search matching for catalogue pickers — the browser twin of the
 * server-side `searchCondition` in `@/lib/api-utils` (which is server-only, so
 * client components can't import it).
 *
 * Every whitespace-separated token in the query must match at least one field
 * (AND across tokens, OR across fields), case-insensitively, and matching is
 * substring-based — not prefix-only — so "Equal Tee", "Tee" and "030" all find
 * CPVC-030 ("CPVC Equal Tee"). A token also matches a field with punctuation
 * stripped from both sides, so "CPVC030" hits the code "CPVC-030" and "34"
 * hits the size '3/4"'. An empty query matches everything.
 */
export function matchesSearch(fields: Array<string | undefined | null>, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystacks = fields.map((f) => (f ?? "").toLowerCase());
  const stripped = haystacks.map((h) => h.replace(/[^a-z0-9]/g, ""));
  return tokens.every((tok) => {
    const needle = tok.replace(/[^a-z0-9]/g, "");
    return haystacks.some((h, i) => h.includes(tok) || (needle !== "" && stripped[i].includes(needle)));
  });
}
