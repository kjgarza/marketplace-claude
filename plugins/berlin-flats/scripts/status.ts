#!/usr/bin/env bun
// status.ts — where the search stands against the goal in config.toml, as one short JSON document.
// Reads only: it never fetches a page and never changes a listing. Ad titles and descriptions are
// left out on purpose: they are strangers' text, and they made `queue.ts filtered` too big to read.
//
// Usage: bun scripts/status.ts
import { getByVerdicts, getDb, getLastSuccessfulRunAt, getLatestRuns, getQueue } from "./db.ts";
import { loadConfig } from "./config.ts";
import { fitScore } from "./fit-score.ts";
import { evaluatePortalHealth } from "./health.ts";
import { DEFAULT_NEAR_MISS_RENT_PCT, DEFAULT_NEAR_MISS_SIZE_PCT, evaluatePrefs } from "./prefs.ts";
import { byUrgency, isoDate, nextStep, SHORTLIST } from "./next-step.ts";
import { daysInState } from "./queue.ts";
import { BROWSER_PORTALS } from "./browser-plan.ts";
import type { Listing, PluginConfig, SearchCriteria } from "./types.ts";

// Enough to choose from, small enough that the whole document is always read.
const MAX_ROWS = 10;
// Older ads say little about what the market offers now.
const LOOSEN_WINDOW_DAYS = 30;
// One step beyond the current limits: small enough to be a realistic concession.
const BAND_STEP = 0.10;
const ROOMS_STEP = 1;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export const BENDABLE = ["rent", "size", "rooms", "postcodes"] as const;
export type Bendable = (typeof BENDABLE)[number];

const daysUntil = (date: string | null, now: Date) =>
  date ? Math.ceil((Date.parse(date) - now.getTime()) / DAY_MS) : null;

function rawOf(l: Listing): Record<string, unknown> {
  try { return JSON.parse(l.raw_json || "{}") ?? {}; } catch { return {}; }
}

/**
 * "01.03.2027" → "2027-03-01", "sofort" → today. Anything else is unknown, never passed on.
 * Falls back to "ab sofort" / "ab 01.03.2027" in the title: some portals say it nowhere else.
 */
export function availableOn(l: Listing, now: Date): string | null {
  const stated = rawOf(l).available_from;
  const v = typeof stated === "string" ? stated : l.title?.match(/\bab\s+(sofort\b|\d{2}\.\d{2}\.\d{4})/i)?.[1];
  if (!v) return null;
  if (/^sofort$/i.test(v.trim())) return now.toISOString().slice(0, 10);
  const m = v.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

export function moveInFit(available: string | null, earliest: string | null, latest: string | null) {
  if (!available) return "unknown";
  if (earliest && available < earliest) return "before_window";
  if (latest && available > latest) return "after_window";
  return "in_window";
}

/** The criteria with one limit moved a single step. */
function loosen(s: SearchCriteria, what: Bendable): { criteria: SearchCriteria; change: string } {
  if (what === "rent") {
    const pct = +((s.near_miss_rent_pct ?? DEFAULT_NEAR_MISS_RENT_PCT) + BAND_STEP).toFixed(2);
    return { criteria: { ...s, near_miss_rent_pct: pct }, change: `near_miss_rent_pct = ${pct}` };
  }
  if (what === "size") {
    const pct = +((s.near_miss_size_pct ?? DEFAULT_NEAR_MISS_SIZE_PCT) + BAND_STEP).toFixed(2);
    return { criteria: { ...s, near_miss_size_pct: pct }, change: `near_miss_size_pct = ${pct}` };
  }
  if (what === "rooms") {
    const min = s.min_rooms - ROOMS_STEP;
    return { criteria: { ...s, min_rooms: min }, change: `min_rooms = ${min}` };
  }
  return { criteria: { ...s, postcodes: undefined }, change: "no postcodes list, districts only" };
}

// Rows filtered for these reasons failed a limit the user could move. Swaps, WBS flats, sublets
// and deal breakers stay out whatever the limits are.
const LIMIT_REASONS = new Set(["rent", "size", "rooms", "district"]);

/** How many filtered flats each concession, taken alone, would let in. */
export function loosenCounts(rows: Listing[], s: SearchCriteria, order: readonly Bendable[]) {
  const failed = rows
    .filter((r) => r.verdict === "filtered" && LIMIT_REASONS.has(r.reject_reason ?? ""))
    .map((r) => ({ ...r, description: (rawOf(r).description as string | undefined) ?? null }));
  const passes = (r: Listing, c: SearchCriteria) => evaluatePrefs(r, c).status !== "reject";
  // Filtered under older, tighter settings; no concession is needed to get these back.
  const nowPass = failed.filter((r) => passes(r, s));
  const stillFail = failed.filter((r) => !passes(r, s));
  return {
    window_days: LOOSEN_WINDOW_DAYS,
    pass_todays_settings: { count: nowPass.length, ids: nowPass.slice(0, MAX_ROWS).map((r) => r.id) },
    options: order.map((what) => {
      const { criteria, change } = loosen(s, what);
      const hits = stillFail.filter((r) => passes(r, criteria));
      return { criterion: what, change, would_let_in: hits.length, ids: hits.slice(0, MAX_ROWS).map((r) => r.id) };
    }),
  };
}

export function buildStatus(cfg: PluginConfig = loadConfig(), now: Date = new Date()) {
  const earliest = isoDate(cfg.profile.move_in_earliest);
  const latest = isoDate(cfg.profile.move_in_latest);
  const applyFrom = isoDate(cfg.goal?.apply_from);
  const warnings: string[] = [];
  if (!latest) warnings.push("profile.move_in_latest is missing or not YYYY-MM-DD: the goal has no deadline");
  if (cfg.goal?.apply_from !== undefined && !applyFrom) warnings.push("goal.apply_from is not YYYY-MM-DD: ignored");

  const bend = cfg.goal?.bend;
  const isBendable = (b: string): b is Bendable => (BENDABLE as readonly string[]).includes(b);
  const unknown = (bend ?? []).filter((b) => !isBendable(b));
  if (unknown.length) warnings.push(`goal.bend: unknown ${unknown.join(", ")}; use ${BENDABLE.join(", ")}`);

  const fitOf = (l: Listing) =>
    fitScore({ ...l, description: (rawOf(l).description as string | undefined) ?? null }, cfg, now).score;
  const compact = (l: Listing) => {
    const available = availableOn(l, now);
    return {
      id: l.id, portal: l.portal, url: l.url, postcode: l.postcode ?? null,
      rooms: l.rooms, sqm: l.sqm, warm_rent: l.warm_rent, cold_rent: l.cold_rent,
      fit: fitOf(l),
      near_miss: l.reject_reason?.startsWith("near_miss:") ? l.reject_reason.slice("near_miss:".length) : null,
      available_from: available, move_in: moveInFit(available, earliest, latest),
      verdict: l.verdict, days_in_state: daysInState(l.verdict_at, now),
    };
  };
  const top = (rows: Listing[]) => ({
    count: rows.length,
    best: rows.map(compact).sort((a, b) => b.fit - a.fit).slice(0, MAX_ROWS),
  });

  const steps = getByVerdicts(SHORTLIST)
    .map((l) => ({ l, verdict: l.verdict, next: nextStep(l, cfg, now)!, fit: fitOf(l) }))
    .sort((a, b) => b.fit - a.fit)
    .sort(byUrgency);
  const due = steps.filter((x) => x.next.is_due);

  const db = getDb();
  const counts = Object.fromEntries(
    (db.query("SELECT verdict, count(*) AS n FROM listings GROUP BY verdict").all() as Array<{ verdict: string; n: number }>)
      .map((r) => [r.verdict, r.n]),
  );
  const newest = db.query(
    "SELECT max(coalesce(first_seen_at, fetched_at)) AS t FROM listings WHERE verdict NOT IN ('filtered', 'block')",
  ).get() as { t: string | null };
  const since = new Date(now.getTime() - LOOSEN_WINDOW_DAYS * DAY_MS).toISOString();
  const recent = db.query("SELECT * FROM listings WHERE first_seen_at >= $since ORDER BY id DESC").all({ $since: since } as never) as Listing[];
  const userRejections = db.query(
    "SELECT id, reject_reason AS reason FROM listings WHERE verdict='rejected' AND reject_reason IS NOT NULL ORDER BY verdict_at DESC LIMIT $n",
  ).all({ $n: MAX_ROWS } as never);

  const hoursSince = (d: Date | null) => (d ? Math.floor((now.getTime() - d.getTime()) / HOUR_MS) : null);
  const latestRuns = new Map(getLatestRuns().map((r) => [r.portal, r]));
  const browser: string[] = cfg.portals.browser?.length ? cfg.portals.browser : [...BROWSER_PORTALS];
  const portals = [...new Set([...cfg.portals.enabled, ...browser])].map((portal) => {
    const run = latestRuns.get(portal);
    return {
      portal, via: cfg.portals.enabled.includes(portal) ? "http" : "chrome", last_status: run?.status ?? null,
      hours_since_run: hoursSince(run?.ts ? new Date(run.ts.replace(" ", "T") + "Z") : null),
      hours_since_ok: hoursSince(getLastSuccessfulRunAt(portal)),
      drift: evaluatePortalHealth(portal).drift,
    };
  });

  return {
    today: now.toISOString().slice(0, 10),
    goal: {
      move_in_earliest: earliest, move_in_latest: latest, days_to_latest: daysUntil(latest, now),
      apply_from: applyFrom, days_to_apply_from: daysUntil(applyFrom, now), bend: bend ?? null,
      postcodes: cfg.search.postcodes?.length ?? 0, min_rooms: cfg.search.min_rooms, min_sqm: cfg.search.min_sqm,
      max_warm_rent_eur: cfg.search.max_warm_rent_eur, max_cold_rent_eur: cfg.search.max_cold_rent_eur ?? null,
    },
    warnings,
    portals,
    counts,
    days_since_new_suitable: daysInState(newest.t, now),
    due: {
      count: due.length,
      first: due.slice(0, MAX_ROWS).map(({ l, next }) => ({
        id: l.id, url: l.url, verdict: l.verdict, action: next.action, since: next.due,
        needs_message: next.message !== null, has_draft: Boolean(l.draft),
      })),
      next_date: steps.filter((x) => !x.next.is_due).map((x) => x.next.due).sort()[0] ?? null,
    },
    undecided: top([...getQueue("review"), ...getQueue("pending")]),
    accepted_not_contacted: top(getByVerdicts(["accepted"])),
    in_progress: top(getByVerdicts(["contacted", "viewing", "applied", "offer"])),
    rejected_because: userRejections,
    loosen: loosenCounts(recent, cfg.search, bend ? bend.filter(isBendable) : BENDABLE),
  };
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(buildStatus(), null, 1) + "\n");
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
