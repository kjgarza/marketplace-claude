// report.ts — the three groups every hunt/triage view shows, plus the per-source footer line.
import type { Listing } from "./types.ts";

export interface Groups<T> { matches: T[]; near_misses: T[]; incomplete: T[] }

export function groupOf(l: Pick<Listing, "reject_reason" | "completeness" | "verdict">): "matches" | "near_misses" | "incomplete" {
  if (l.reject_reason?.startsWith("near_miss")) return "near_misses";
  if (l.completeness === "incomplete") return "incomplete";
  return "matches";
}

export function groupListings<T extends Pick<Listing, "reject_reason" | "completeness" | "verdict">>(rows: T[]): Groups<T> {
  const out: Groups<T> = { matches: [], near_misses: [], incomplete: [] };
  for (const r of rows) {
    if (r.verdict !== "pending" && r.verdict !== "review") continue;
    out[groupOf(r)].push(r);
  }
  return out;
}

/** `kleinanzeigen ok 25 cards, 4 new, 19 filtered (12 swap, 5 furnished_temp, 2 wanted)` */
export function footerLine(portal: string, status: string, cards: number, fresh: Listing[]): string {
  const filtered = fresh.filter((l) => l.verdict === "filtered");
  const byReason = new Map<string, number>();
  for (const l of filtered) byReason.set(l.reject_reason ?? "other", (byReason.get(l.reject_reason ?? "other") ?? 0) + 1);
  const detail = [...byReason].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${n} ${r}`).join(", ");
  return `${portal} ${status} ${cards} cards, ${fresh.length} new, ${filtered.length} filtered${detail ? ` (${detail})` : ""}`;
}
