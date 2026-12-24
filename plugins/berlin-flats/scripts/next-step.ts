// next-step.ts — the contact rule: every shortlisted flat has one next step and a date it is due.
// The board, status.ts and contact.ts all read it from here, so they never disagree.
import type { Listing, PluginConfig } from "./types.ts";

export type Action =
  | "contact_or_drop" | "nudge" | "close_no_reply" | "set_viewing_date" | "apply_or_drop" | "ask_status" | "answer_offer";

export interface NextStep {
  action: Action;
  /** YYYY-MM-DD, Berlin time. */
  due: string;
  is_due: boolean;
  /** Which scribe mode writes the message for this step; null when no message is needed. */
  message: "inquiry" | "nudge" | null;
}

// Good flats go within days, so a flat that is still uncontacted after two needs a decision.
const CONTACT_DAYS = 2;
// Berlin landlords answer within a few days or not at all: one nudge, then let it go.
const NUDGE_DAYS = 4;
const CLOSE_DAYS = 4;
// A viewing without a quick application loses the flat.
const APPLY_DAYS = 1;
// Property managers take about a week to go through applications.
const STATUS_DAYS = 7;

export const SHORTLIST = ["accepted", "contacted", "viewing", "applied", "offer"];
const CLOSEST_TO_LEASE = [...SHORTLIST].reverse();

/** TOML dates arrive as a string when quoted and as a Date when not. */
export function isoDate(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : null;
}

/** Calendar day in Berlin; "sv-SE" formats as YYYY-MM-DD. */
export const berlinDay = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

/** SQLite writes "YYYY-MM-DD HH:MM:SS" in UTC. */
const dayOf = (ts: string | null | undefined) =>
  ts ? berlinDay(new Date(ts.includes("T") ? ts : ts.replace(" ", "T") + "Z")) : null;

export function nextStep(l: Listing, cfg: PluginConfig, now: Date = new Date()): NextStep | null {
  const today = berlinDay(now);
  const step = (action: Action, due: string, message: NextStep["message"] = null): NextStep =>
    ({ action, due, is_due: due <= today, message });
  // A row from before timestamps were kept has waited long enough.
  const after = (since: string | null, days: number) => (since ? addDays(since, days) : today);
  const since = dayOf(l.verdict_at);
  const nudged = dayOf(l.nudged_at);

  switch (l.verdict) {
    case "accepted": {
      const due = after(since, CONTACT_DAYS);
      const applyFrom = isoDate(cfg.goal?.apply_from);
      return step("contact_or_drop", applyFrom && applyFrom > due ? applyFrom : due, "inquiry");
    }
    case "contacted":
      return nudged ? step("close_no_reply", addDays(nudged, CLOSE_DAYS)) : step("nudge", after(since, NUDGE_DAYS), "nudge");
    case "viewing":
      return l.viewing_at ? step("apply_or_drop", addDays(l.viewing_at, APPLY_DAYS)) : step("set_viewing_date", today);
    case "applied":
      return step("ask_status", after(nudged ?? since, STATUS_DAYS), "nudge");
    case "offer":
      return step("answer_offer", today);
    default:
      return null;
  }
}

/** Closest to a lease first, then longest overdue. Stable, so equal flats keep their order (fit). */
export function byUrgency(a: { verdict?: string; next: NextStep }, b: { verdict?: string; next: NextStep }): number {
  const stage = (v?: string) => CLOSEST_TO_LEASE.indexOf(v ?? "");
  return stage(a.verdict) - stage(b.verdict) || a.next.due.localeCompare(b.next.due);
}

/**
 * Shortlisted flats that need a message written now: the step is due, or a freshly accepted flat
 * comes due within the contact window. Flats parked until `apply_from` wait: they may be gone by then.
 */
export function needsDraft(l: Listing, cfg: PluginConfig, now: Date = new Date()): NextStep | null {
  const next = nextStep(l, cfg, now);
  if (!next?.message || l.draft) return null;
  const soon = next.action === "contact_or_drop" && next.due <= addDays(berlinDay(now), CONTACT_DAYS);
  return next.is_due || soon ? next : null;
}
