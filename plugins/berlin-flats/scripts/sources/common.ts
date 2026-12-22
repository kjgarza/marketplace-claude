// sources/common.ts — what every plain-HTTP source shares: the search loop (pages, pacing and
// walls are handled by the injected fetchPage), the card filter that saves detail fetches, and
// the detail budget. A source supplies URLs and parsers; this file does the walking.
import type { CheerioAPI } from "cheerio";
import type { Listing, PluginConfig, RawListing, RunUrlRecord, ScrapeResult } from "../types.ts";
import { getLastSuccessfulRunAt, isSeen, listDetailCandidates, markGone } from "../db.ts";
import { categoryOptions, classifyCategory, detectWbs } from "../extract.ts";
import { matchDistrict } from "../districts.ts";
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

/** A page this large with zero parsed cards means the card markup changed, not that the search is empty. */
// A normal Kleinanzeigen search page is ~800 KB (probe 2026-12-18); an empty-result page is a few tens of KB.
export const PARSE_ERROR_MIN_HTML = 200_000;

export type RunStatus = "ok" | "empty" | "blocked" | "error" | "parse_error";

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
  /** Configured districts this portal has no search page for. */
  unsearched_districts: string[];
  /** One record per search page fetched (`run_urls`). */
  urls: RunUrlRecord[];
  /** Why no cards: the search error, or null when the page simply listed nothing. */
  error: string | null;
}

export interface HttpSourceSpec {
  portal: string;
  searchUrls(cfg: PluginConfig): string[];
  /** Configured districts none of the search URLs covers. Absent: the search is city-wide. */
  unsearchedDistricts?(cfg: PluginConfig): string[];
  parseCards(html: string, now: Date): Parsed[];
  parseDetail(html: string, url: string, now: Date): Parsed;
  /**
   * URL of the page after `page` (1-based): taken from the page itself, or composed from `ctx`
   * (the start URL, this page's cards and the previous successful run). Absent: one page per start URL.
   */
  nextPageUrl?(html: string, currentUrl: string, page: number, ctx: { startUrl: string; cards: Parsed[]; since: Date | null }): string | null;
  maxSearchPages?: number;
  /** In-area result count printed on the page, logged next to spillover counts (ImmoScout24). */
  areaCount?(html: string): number | null;
  /** Zero cards from a page of at least this many bytes is a `parse_error`, not `empty`. Absent: never. */
  parseErrorMinHtml?: number;
  /**
   * A link on the first page to the same search in a stable order, followed before paging. degewo's
   * default order (rooms) has ties and its pages overlap: 84 of 104 flats seen on 2026-12-18.
   */
  stableOrderUrl?(html: string, currentUrl: string): string | null;
  /** The result count the site states on its first page, to report a search that saw fewer. */
  statedTotal?(html: string): number | null;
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
  if (classifyCategory(card.title, card.description, categoryOptions(cfg.profile)) !== "flat") return true;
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
  const since = getLastSuccessfulRunAt(portal);

  // 1. Search pages: follow the page's own pagination links, paced by the client. Stop at the first wall.
  const byId = new Map<string, Parsed>();
  const states: Array<"ok" | "blocked" | "error"> = [];
  const visited = new Set<string>();
  let lastStatus: number | null = null;
  let htmlLength = 0;
  let searchError: string | null = null;
  let maxPageLength = 0;
  const urlRuns: RunUrlRecord[] = [];
  let searchPages = 0;
  let searchNote: string | null = null;
  let walled = false;
  let statedTotal: number | null = null;
  for (const currentStart of spec.searchUrls(cfg)) {
    let url: string | null = currentStart;
    // The search's first page, or the stable-order link it was restarted from.
    let pageStart: string = currentStart;
    let reordered = false;
    for (let page = 1; url && page <= maxPages; page++) {
      if (visited.has(url)) break;
      visited.add(url);
      log(`[hunt] URL: ${url}`);
      const res = await fetchPage(url);
      states.push(res.state);
      lastStatus = res.status;
      if (res.state !== "ok" || !res.html) {
        searchError = res.error ?? res.state;
        urlRuns.push({ url, page, cards: 0, new: 0, already_seen: 0 });
        if (searchPages > 0) searchNote = `search stopped after ${searchPages} pages: ${searchError}`;
        if (res.state === "blocked") walled = true;
        break;
      }
      searchPages++;
      htmlLength += res.html.length;
      maxPageLength = Math.max(maxPageLength, res.html.length);
      const pageCards = spec.parseCards(res.html, now);
      const unseen = pageCards.filter((c) => !isSeen(portal, c.external_id)).length;
      urlRuns.push({ url, page, cards: pageCards.length, new: unseen, already_seen: pageCards.length - unseen });
      const areaCount = spec.areaCount ? spec.areaCount(res.html) : null;
      // "Weitere Treffer in angrenzenden Regionen" cards are outside the searched area: they stay only when
      // their own district is a configured one. One expose ID is kept once per run, in-area copy preferred.
      let spill = 0, spillDropped = 0;
      for (const card of pageCards) {
        if (!card.external_id) continue;
        if (card.spillover) {
          spill++;
          if (matchDistrict(cfg.search.districts, card) !== "match") { spillDropped++; continue; }
        }
        const prev = byId.get(card.external_id);
        if (!prev || (prev.spillover && !card.spillover)) byId.set(card.external_id, card);
      }
      if (areaCount !== null || spill > 0) {
        log(`[hunt] page: ${pageCards.length} cards, in-area count ${areaCount ?? "?"}, spillover ${spill} (${spillDropped} dropped)`);
      }
      if (page === 1 && statedTotal === null && spec.statedTotal) statedTotal = spec.statedTotal(res.html);
      // Restart once from the stable-order link; its cards dedupe against this page's.
      const stable: string | null = page === 1 && !reordered && spec.stableOrderUrl ? spec.stableOrderUrl(res.html, url) : null;
      if (stable && !visited.has(stable)) { reordered = true; url = stable; pageStart = stable; page = 0; continue; }
      const startUrl: string = pageStart;
      url = spec.nextPageUrl ? spec.nextPageUrl(res.html, url, page, { startUrl, cards: pageCards, since }) : null;
      if (url && page === maxPages) searchNote = `search capped at ${maxPages} pages`;
    }
    if (walled) break;
  }
  const cards = [...byId.values()];
  if (!walled && statedTotal !== null && cards.length < statedTotal) {
    const shortfall = `saw ${cards.length} of ${statedTotal} listings the site reports`;
    searchNote = searchNote ? `${searchNote}; ${shortfall}` : shortfall;
  }

  const base: SourceResult = {
    raw: [], status: "empty", http_status: lastStatus, ms: 0, cards: cards.length, html_length: htmlLength,
    detail_ok: 0, detail_failed: 0, detail_blocked: null, search_pages: searchPages, search_note: searchNote, error: null, urls: urlRuns,
    unsearched_districts: spec.unsearchedDistricts?.(cfg) ?? [],
  };
  const finish = (r: SourceResult): SourceResult => ({ ...r, ms: Date.now() - started });

  if (cards.length === 0) {
    let status: RunStatus;
    if (states.includes("blocked")) status = "blocked";
    else if (states.includes("error") && !states.includes("ok")) status = "error";
    else if (spec.parseErrorMinHtml !== undefined && maxPageLength > spec.parseErrorMinHtml) status = "parse_error";
    else status = "empty";
    const error = status === "empty" ? null
      : status === "parse_error" ? `fetched a ${maxPageLength}-byte page but parsed 0 cards: the card markup probably changed`
      : (searchError ?? status);
    return finish({ ...base, status, error });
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
