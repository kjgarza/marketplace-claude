// sources/common.ts — what every plain-HTTP source shares: the search loop (pages, pacing and
// walls are handled by the injected fetchPage), the card filter that saves detail fetches, and
// the detail budget. A source supplies URLs and parsers; this file does the walking.
import type { CheerioAPI } from "cheerio";
import type { Listing, PluginConfig, RawListing, ScrapeResult } from "../types.ts";
import { isSeen, listDetailCandidates, markGone } from "../db.ts";
import { classifyCategory, detectWbs } from "../extract.ts";
import { evaluatePrefs } from "../prefs.ts";
import { parseFloatDe } from "../parse-listing.ts";

/** At most this many detail pages are fetched per portal per run; the rest wait for the next run. */
export const MAX_DETAIL_FETCHES = 10;

/**
 * Search pages followed per start URL. degewo listed 104 flats on 11 pages of 10 on 2026-12-17;
 * 12 covers it with one page to spare, and at the 4 s pacing bounds a source to about 50 s of
 * search requests.
 */
export const MAX_SEARCH_PAGES = 12;

export type RunStatus = "ok" | "empty" | "blocked" | "error";

/** A parsed card or detail page. `wbs`: true = required, false = stated not required, null/absent = unknown. */
export type Parsed = Listing & { wbs?: boolean | null; available_from?: string | null };

export interface SourceDeps {
  fetchPage: (url: string) => Promise<ScrapeResult>;
  now: Date;
  log?: (msg: string) => void;
}

export interface SourceResult {
  raw: RawListing[];
  status: RunStatus;
  http_status: number | null;
  ms: number;
  /** Distinct cards found across the search pages. */
  cards: number;
  html_length: number;
  detail_ok: number;
  detail_failed: number;
  /** Set when a detail fetch hit a wall; the rest of the budget was dropped. */
  detail_blocked: string | null;
  /** Search pages fetched; `search_note` explains a search that stopped early. */
  search_pages: number;
  search_note: string | null;
  /** Why no cards: the search error, or null when the page simply listed nothing. */
  error: string | null;
}

export interface HttpSourceSpec {
  portal: string;
  searchUrls(cfg: PluginConfig): string[];
  parseCards(html: string, now: Date): Parsed[];
  parseDetail(html: string, url: string, now: Date): Parsed;
  /** URL of the page after `page` (1-based), taken from the page itself. Absent: one page per start URL. */
  nextPageUrl?(html: string, currentUrl: string, page: number): string | null;
  maxSearchPages?: number;
}

// ---- parsing helpers shared by the municipal parsers ----

export const clean = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

/** First German-formatted number in the text ("ca. 71.7 m²" → 71.7, "1.024,56 €" → 1024.56), else null. */
export function numberDe(text: string | null | undefined): number | null {
  const m = (text ?? "").match(/\d[\d.,]*/);
  if (!m) return null;
  const n = parseFloatDe(m[0].replace(/[.,]+$/, ""));
  return n !== null && Number.isFinite(n) ? n : null;
}

export function absoluteUrl(href: string, base: string): string {
  const u = new URL(href, base);
  u.hash = "";
  return u.toString();
}

/** The `[page]` query parameter of a TYPO3 pagination link, else null. */
function pageParam(url: URL): number | null {
  for (const [k, v] of url.searchParams) {
    if (/\[page\]$/.test(k) && /^\d+$/.test(v)) return Number(v);
  }
  return null;
}

/**
 * The pagination link to page `page + 1`, resolved against the current URL. Municipal sites sign
 * their filter and page URLs (TYPO3 cHash), so we follow the links the page offers and never
 * compose one. Links to other hosts are ignored.
 */
export function findNextPageLink($: CheerioAPI, currentUrl: string, page: number): string | null {
  const here = new URL(currentUrl);
  let found: string | null = null;
  $("a[href]").each((_, a) => {
    if (found) return;
    const href = $(a).attr("href") ?? "";
    if (!/page/i.test(href)) return;
    let u: URL;
    try { u = new URL(href, currentUrl); } catch { return; }
    if (u.hostname !== here.hostname) return;
    if (pageParam(u) === page + 1) { u.hash = ""; found = u.toString(); }
  });
  return found;
}

/**
 * WBS decision. A structured "WBS erforderlich: Ja" field wins. Otherwise a WBS marker in the
 * title counts even when the structured field says "Nein" (WBM's pages contradict themselves:
 * title "WBS 160/180/220 …" with "WBS erforderlich: Nein"). A stated "Nein" then also rules out
 * the free description, which often explains WBS rules ("kein WBS nötig, Einkommen über der
 * WBS-Grenze") without requiring one. Without a structured field, title and description decide.
 */
export function resolveWbs(structured: boolean | null, title: string, description: string | null): boolean {
  if (structured === true) return true;
  if (detectWbs(title)) return true;
  if (structured === false) return false;
  return detectWbs(title, description);
}

// ---- hunt-side plumbing ----

function toRaw(l: Parsed, hasDetail?: boolean): RawListing {
  return {
    portal: l.portal, url: l.url, title: l.title || "", external_id: l.external_id,
    description: l.description ?? null, cold_rent: l.cold_rent ?? null,
    warm_rent: l.warm_rent ?? null, sqm: l.sqm ?? null, rooms: l.rooms ?? null,
    district: l.district ?? null, postcode: l.postcode ?? null,
    published_at: l.posted_at ?? null,
    ...(l.wbs === undefined || l.wbs === null ? {} : { wbs: l.wbs }),
    ...(l.available_from ? { available_from: l.available_from } : {}),
    ...(hasDetail === undefined ? {} : { has_detail: hasDetail }),
  };
}

/** Detail fields override card fields, but only where the detail page actually has a value. */
function mergeDetail(card: Parsed, detail: Parsed): Parsed {
  const out: Parsed = { ...card };
  for (const [k, v] of Object.entries(detail)) {
    if (k === "external_id" || k === "url" || k === "wbs") continue;
    if (v !== null && v !== undefined && v !== "") (out as unknown as Record<string, unknown>)[k] = v;
  }
  // A WBS marker on either page counts; "not required" needs the detail page to say so.
  out.wbs = card.wbs === true || detail.wbs === true ? true : detail.wbs ?? card.wbs ?? null;
  return out;
}

/** True when card data alone already rules the listing out: it needs no detail page. */
function rejectedByCard(card: Parsed, cfg: PluginConfig): boolean {
  if (classifyCategory(card.title, card.description) !== "flat") return true;
  const wbs = card.wbs ?? detectWbs(card.title, card.description);
  if (wbs && cfg.profile.wbs !== true) return true;
  return evaluatePrefs(card, cfg.search).status === "reject";
}

export async function collectListings(spec: HttpSourceSpec, cfg: PluginConfig, deps: SourceDeps): Promise<SourceResult> {
  const started = Date.now();
  const { fetchPage, now } = deps;
  const log = deps.log ?? (() => {});
  const { portal } = spec;
  const maxPages = spec.maxSearchPages ?? 1;

  // 1. Search pages: follow the page's own pagination links, paced by the client. Stop at the first wall.
  const byId = new Map<string, Parsed>();
  const states: Array<"ok" | "blocked" | "error"> = [];
  const visited = new Set<string>();
  let lastStatus: number | null = null;
  let htmlLength = 0;
  let searchError: string | null = null;
  let searchPages = 0;
  let searchNote: string | null = null;
  let walled = false;
  for (const startUrl of spec.searchUrls(cfg)) {
    let url: string | null = startUrl;
    for (let page = 1; url && page <= maxPages; page++) {
      if (visited.has(url)) break;
      visited.add(url);
      log(`[hunt] URL: ${url}`);
      const res = await fetchPage(url);
      states.push(res.state);
      lastStatus = res.status;
      if (res.state !== "ok" || !res.html) {
        searchError = res.error ?? res.state;
        if (page > 1) searchNote = `search stopped after ${searchPages} pages: ${searchError}`;
        if (res.state === "blocked") walled = true;
        break;
      }
      searchPages++;
      htmlLength += res.html.length;
      for (const card of spec.parseCards(res.html, now)) {
        if (card.external_id && !byId.has(card.external_id)) byId.set(card.external_id, card);
      }
      url = spec.nextPageUrl ? spec.nextPageUrl(res.html, url, page) : null;
      if (url && page === maxPages) searchNote = `search capped at ${maxPages} pages`;
    }
    if (walled) break;
  }
  const cards = [...byId.values()];

  const base: SourceResult = {
    raw: [], status: "empty", http_status: lastStatus, ms: 0, cards: cards.length, html_length: htmlLength,
    detail_ok: 0, detail_failed: 0, detail_blocked: null, search_pages: searchPages, search_note: searchNote, error: null,
  };
  const finish = (r: SourceResult): SourceResult => ({ ...r, ms: Date.now() - started });

  if (cards.length === 0) {
    let status: RunStatus;
    if (states.includes("blocked")) status = "blocked";
    else if (states.includes("error") && !states.includes("ok")) status = "error";
    else status = "empty";
    return finish({ ...base, status, error: status === "empty" ? null : (searchError ?? status) });
  }

  // 2. Detail pages: new cards first, then listings still waiting from earlier runs.
  const raws: RawListing[] = [];
  let budget = MAX_DETAIL_FETCHES;
  let detailOk = 0;
  let detailFailed = 0;
  let detailBlocked: string | null = null;

  const fetchDetail = async (url: string): Promise<{ detail: Parsed | null; status: number | null }> => {
    budget--;
    const res = await fetchPage(url);
    if (res.state === "blocked") { detailBlocked = res.error ?? "blocked"; budget = 0; }
    if (res.state !== "ok" || res.html.length <= 200) { detailFailed++; return { detail: null, status: res.status }; }
    detailOk++;
    return { detail: spec.parseDetail(res.html, url, now), status: res.status };
  };

  for (const card of cards) {
    if (isSeen(card.portal, card.external_id)) continue;
    if (rejectedByCard(card, cfg)) { raws.push(toRaw(card)); continue; }
    if (budget <= 0) { raws.push(toRaw(card, false)); continue; }
    const { detail } = await fetchDetail(card.url);
    if (!detail) continue; // failed or blocked: the listing stays unseen and is retried next run
    raws.push(toRaw(mergeDetail(card, detail), true));
  }

  if (budget > 0) {
    for (const waiting of listDetailCandidates(portal, budget)) {
      if (budget <= 0) break;
      const { detail, status: httpStatus } = await fetchDetail(waiting.url);
      if (!detail) {
        if (httpStatus === 404 || httpStatus === 410) markGone(portal, waiting.external_id);
        continue;
      }
      raws.push(toRaw({ ...detail, portal, url: waiting.url, external_id: waiting.external_id }, true));
    }
  }

  return finish({ ...base, raw: raws, status: "ok", detail_ok: detailOk, detail_failed: detailFailed, detail_blocked: detailBlocked });
}
