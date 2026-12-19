#!/usr/bin/env bun
// saved-searches.ts — the portals' own saved searches (alerts), stored as search URLs so the Chrome
// hunt can sweep them instead of the URLs browser-plan.ts builds (issue #66, option 1).
//
// The alerts hold the postcode lists and filters the portals accept (Immowelt: 4 searches of up to
// 6 postcodes; ImmoScout24: one search of 19 drawn postcode areas). Ingest still applies the config
// filters, so a listing the portal lets through but the config rejects is filtered, not trusted.
//
// Usage:
//   bun scripts/saved-searches.ts --list
//   bun scripts/saved-searches.ts --portal immowelt --add --stdin --label "10963 (+5)" < url.txt
//       Adds one URL the user copied from the portal's saved-search page (Immowelt: "Treffer
//       anzeigen" on /nutzerportal/gespeicherte-suchen; ImmoScout24: "N Ergebnisse anzeigen" on
//       /savedsearch/myscout/manage). The user copies it: the Chrome extension redacts URLs with
//       a query string, and the hunt does not work around that.
//   bun scripts/saved-searches.ts --portal immowelt --file urls.json
//       Replaces the portal's list with a JSON array of URLs or {url,label}. Nothing is replaced if
//       no entry is valid.
//   bun scripts/saved-searches.ts --portal immoscout24 --clear
//
// State: $BERLIN_FLATS_STATE_DIR/saved-searches.json (default ~/.claude/berlin-flats/).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveStateDir as stateDir } from "./db.ts";

export const SAVED_SEARCH_PORTALS = ["immowelt", "immoscout24"] as const;
export type SavedSearchPortal = (typeof SAVED_SEARCH_PORTALS)[number];

export interface SavedSearch { url: string; label: string; captured_at: string }
export interface SavedSearchStore { version: 1; portals: Partial<Record<SavedSearchPortal, SavedSearch[]>> }

// Where each portal's saved searches may point. Exact host and a path prefix: a saved-search entry
// is navigated to as stored, so nothing else (an expose page, a settings or unsubscribe link) may pass.
const RULES: Record<SavedSearchPortal, { host: string; path: (p: string) => boolean; drop: string[] }> = {
  // m= is Immowelt's click-source tag; the saved-search page also repeats order=DateDesc.
  immowelt: { host: "www.immowelt.de", path: (p) => p === "/classified-search", drop: ["m"] },
  // /Suche/shape/… (drawn areas), /Suche/de/… (districts) and /Suche/radius/… are all result lists.
  immoscout24: { host: "www.immobilienscout24.de", path: (p) => p.startsWith("/Suche/"), drop: ["enteredFrom"] },
};

export function isSavedSearchPortal(p: string): p is SavedSearchPortal {
  return (SAVED_SEARCH_PORTALS as readonly string[]).includes(p);
}

/** The URL to store for a saved search, or an error. Repeated parameters keep their first value. */
export function normalizeSavedSearchUrl(portal: SavedSearchPortal, raw: string): { url: string } | { error: string } {
  let u: URL;
  try { u = new URL(String(raw ?? "").trim()); } catch { return { error: "not a URL" }; }
  const rule = RULES[portal];
  if (u.protocol !== "https:") return { error: "not https" };
  if (u.hostname.toLowerCase() !== rule.host) return { error: `host ${u.hostname} is not ${rule.host}` };
  if (!rule.path(u.pathname)) return { error: `path ${u.pathname} is not a search result list` };
  const q = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (!rule.drop.includes(k) && !q.has(k)) q.append(k, v);
  if (portal === "immowelt" && !q.get("locations")) return { error: "no locations parameter" };
  if (portal === "immoscout24" && u.pathname.startsWith("/Suche/shape") && !q.get("shape")) return { error: "no shape parameter" };
  const qs = q.toString();
  return { url: `${u.origin}${u.pathname}${qs ? `?${qs}` : ""}` };
}

export function storePath(): string {
  return join(stateDir(), "saved-searches.json");
}

export function loadSavedSearches(path = storePath()): SavedSearchStore {
  if (!existsSync(path)) return { version: 1, portals: {} };
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as SavedSearchStore;
    return s && typeof s === "object" && s.portals && typeof s.portals === "object" ? { version: 1, portals: s.portals } : { version: 1, portals: {} };
  } catch {
    // A corrupt file must not stop the hunt: the plan falls back to built URLs.
    return { version: 1, portals: {} };
  }
}

export function saveSavedSearches(store: SavedSearchStore, path = storePath()): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(store, null, 2) + "\n");
}

export interface ImportResult { accepted: SavedSearch[]; rejected: { url: unknown; reason: string }[] }

/** The URL of an entry: a bare string or {url}. */
export function entryUrl(e: unknown): string {
  if (typeof e === "string") return e;
  const u = e && typeof e === "object" ? (e as { url?: unknown }).url : undefined;
  return typeof u === "string" ? u : "";
}

/** Validate entries and drop duplicates. */
export function validateEntries(portal: SavedSearchPortal, entries: unknown[], now = new Date()): ImportResult {
  const res: ImportResult = { accepted: [], rejected: [] };
  const seen = new Set<string>();
  for (const e of entries) {
    const rawUrl = entryUrl(e);
    const rawLabel = typeof e === "object" && e ? (e as { label?: unknown }).label : null;
    const n = normalizeSavedSearchUrl(portal, rawUrl);
    if ("error" in n) { res.rejected.push({ url: rawUrl, reason: n.error }); continue; }
    if (seen.has(n.url)) { res.rejected.push({ url: rawUrl, reason: "duplicate" }); continue; }
    seen.add(n.url);
    // Labels come from page text: keep them short and single-line, they are shown, never acted on.
    const label = String(rawLabel ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || `${portal} saved search ${res.accepted.length + 1}`;
    res.accepted.push({ url: n.url, label, captured_at: now.toISOString() });
  }
  return res;
}

/** Replace a portal's list (replace) or append to it (add). An empty accepted list changes nothing. */
export function applyImport(store: SavedSearchStore, portal: SavedSearchPortal, accepted: SavedSearch[], mode: "replace" | "add"): SavedSearchStore {
  if (!accepted.length) return store;
  const current = mode === "add" ? (store.portals[portal] ?? []) : [];
  const urls = new Set(current.map((s) => s.url));
  const next = [...current, ...accepted.filter((s) => !urls.has(s.url))];
  return { version: 1, portals: { ...store.portals, [portal]: next } };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const val = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const files = args.flatMap((a, i) => (a === "--file" ? [args[i + 1]] : []));
  const store = loadSavedSearches();

  if (args.includes("--list") || !args.length) {
    for (const p of SAVED_SEARCH_PORTALS) {
      const list = store.portals[p] ?? [];
      console.log(`${p}: ${list.length} saved search${list.length === 1 ? "" : "es"}`);
      for (const s of list) console.log(`  ${s.label} | ${s.captured_at.slice(0, 10)} | ${s.url.length > 140 ? s.url.slice(0, 140) + "…" : s.url}`);
    }
    process.exit(0);
  }

  const portal = val("--portal") ?? "";
  if (!isSavedSearchPortal(portal)) {
    console.error(`--portal must be one of: ${SAVED_SEARCH_PORTALS.join(", ")}`);
    process.exit(1);
  }

  if (args.includes("--clear")) {
    const { [portal]: _gone, ...rest } = store.portals;
    saveSavedSearches({ version: 1, portals: rest });
    console.log(JSON.stringify({ portal, cleared: true }));
    process.exit(0);
  }

  let entries: unknown[] = [];
  if (args.includes("--add")) {
    const url = args.includes("--stdin") ? (await Bun.stdin.text()).trim() : val("--url");
    if (!url) { console.error("--add needs --stdin or --url <url>"); process.exit(1); }
    entries = [{ url, label: val("--label") }];
  } else if (files.length) {
    for (const f of files) {
      const parsed = JSON.parse(readFileSync(f, "utf8"));
      if (!Array.isArray(parsed)) { console.error(`${f}: expected a JSON array`); process.exit(1); }
      entries.push(...parsed);
    }
  } else {
    console.error("Give --list, --file <path> (replace), --add --stdin|--url, or --clear.");
    process.exit(1);
  }

  const res = validateEntries(portal, entries);
  saveSavedSearches(applyImport(store, portal, res.accepted, args.includes("--add") ? "add" : "replace"));
  console.log(JSON.stringify({ portal, accepted: res.accepted.length, rejected: res.rejected, stored: (loadSavedSearches().portals[portal] ?? []).length }));
  if (!res.accepted.length) process.exit(2);
}
