// sources/http-kleinanzeigen.ts — Kleinanzeigen over plain HTTP: one search page per configured
// district, then detail pages within the budget.
import type { PluginConfig, SearchCriteria } from "../types.ts";
import { parseDetail, parseSearchResults } from "../parse-listing.ts";
import { isSeen } from "../db.ts";
import { collectListings, PARSE_ERROR_MIN_HTML, type HttpSourceSpec, type SourceDeps, type SourceResult } from "./common.ts";

// Page 1 of the rental category, default (newest-first) order. The sorted and price-filtered path
// forms (`/sortierung:*`, `/preis:*`) and the RSS feed are disallowed by robots.txt, so filtering
// happens client-side. Berlin-wide is location 3331; district pages come from the location links
// on the Berlin search page (probe of 2026-12-17).
const KA_BASE = "https://www.kleinanzeigen.de/s-wohnung-mieten";
const KA_BERLIN = `${KA_BASE}/berlin/c203l3331`;
const KA_DISTRICT_PAGES: Record<string, string> = {
  "Schöneberg":      `${KA_BASE}/schoeneberg/c203l3443`,
  "Charlottenburg":  `${KA_BASE}/charlottenburg/c203l3332`,
  "Wilmersdorf":     `${KA_BASE}/wilmersdorf/c203l3532`,
  // Kleinanzeigen has no Ortsteil page for these: the Bezirk page covers them (postcodes filter the rest).
  "Kreuzberg":       `${KA_BASE}/friedrichshain-kreuzberg/c203l26918`,
  "Friedrichshain":  `${KA_BASE}/friedrichshain-kreuzberg/c203l26918`,
  "Prenzlauer Berg": `${KA_BASE}/pankow/c203l3464`,
  "Mitte":           `${KA_BASE}/mitte/c203l3518`,
  "Neukölln":        `${KA_BASE}/neukoelln/c203l3386`,
  "Steglitz":        `${KA_BASE}/steglitz/c203l3414`,
  "Tempelhof":       `${KA_BASE}/tempelhof/c203l3402`,
  // Checked 2026-12-23 by the postcodes on each page. Wedding is linked only from the Mitte page.
  // Westend and Friedenau ads are mostly missing from the Charlottenburg and Schöneberg pages.
  "Wedding":         `${KA_BASE}/wedding/c203l3503`,
  "Treptow":         `${KA_BASE}/treptow/c203l3479`,
  "Westend":         `${KA_BASE}/westend/c203l25905`,
  "Friedenau":       `${KA_BASE}/friedenau/c203l17083`,
};

/** One search URL (page 1) per configured district (deduplicated); the whole city when none is usable. */
export function searchUrls(criteria: SearchCriteria): string[] {
  const urls = (criteria.districts ?? []).map((d) => KA_DISTRICT_PAGES[d]).filter((u): u is string => !!u);
  return [...new Set(urls.length ? urls : [KA_BERLIN])];
}

/** Configured districts no search covers. None when the whole-city fallback runs. */
export function unsearchedDistricts(criteria: SearchCriteria): string[] {
  const missing = (criteria.districts ?? []).filter((d) => !KA_DISTRICT_PAGES[d]);
  return missing.length === (criteria.districts ?? []).length ? [] : missing;
}

/**
 * Paging: after page 1 of a district, keep fetching `/seite:N/` until a regular (non-promoted)
 * card is already in state.db or older than the last successful run, so a first run (or a run
 * after a long gap) reaches past page 1 and a routine run stops at the first page that shows an
 * ad we already know. The cap is 5: a page holds about 25 ads and the portal adds roughly 50-100
 * flat ads a day per district, so five pages (~125 ads) cover a week-long gap while a fresh
 * database costs at most 5 paced requests per district (4 s apart, about 2 minutes for the whole
 * run). `/seite:N/` is allowed by robots.txt; price, size, room, sorting and radius URL filters
 * are not, so none are used.
 */
export const KA_MAX_PAGES = 5;

/** `/pankow/c203l3464` -> `/pankow/seite:2/c203l3464`; page 1 is the URL itself. */
export function pageUrl(searchUrl: string, page: number): string {
  if (page <= 1) return searchUrl;
  return searchUrl.replace(/\/(c\d+l\d+)$/, `/seite:${page}/$1`);
}

/**
 * True when the next page should be fetched. Promoted cards (TOP/priority/highlight ads, pinned on
 * page 1 and nearly always already seen) are ignored. Paging stops at the first regular card that
 * is already in state.db, or whose `posted_at` is older than the previous successful run
 * (`since`), on an empty page, and at the cap. A page of only promoted cards keeps paging.
 */
export function shouldFetchNextPage(
  portal: string,
  cards: Array<{ external_id?: string; promoted?: boolean; posted_at?: string | null }>,
  page: number,
  seen: (portal: string, externalId?: string) => boolean = isSeen,
  maxPages: number = KA_MAX_PAGES,
  since: Date | null = null,
): boolean {
  if (page >= maxPages || cards.length === 0) return false;
  return !cards.some((c) => {
    if (c.promoted) return false;
    if (seen(portal, c.external_id)) return true;
    return since != null && isOlderThan(c.posted_at, since);
  });
}

/** A date-only `posted_at` counts as the end of that day, so a same-day ad is never "older". */
function isOlderThan(postedAt: string | null | undefined, since: Date): boolean {
  if (!postedAt) return false;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(postedAt) ? `${postedAt}T23:59:59+01:00` : postedAt);
  return Number.isFinite(t) && t < since.getTime();
}

const PORTAL = "kleinanzeigen";

const spec: HttpSourceSpec = {
  portal: PORTAL,
  searchUrls: (cfg) => searchUrls(cfg.search),
  unsearchedDistricts: (cfg) => unsearchedDistricts(cfg.search),
  maxSearchPages: KA_MAX_PAGES,
  parseErrorMinHtml: PARSE_ERROR_MIN_HTML,
  nextPageUrl: (_html, _url, page, ctx) =>
    shouldFetchNextPage(PORTAL, ctx.cards, page, isSeen, KA_MAX_PAGES, ctx.since) ? pageUrl(ctx.startUrl, page + 1) : null,
  parseCards: (html, now) => parseSearchResults(html, PORTAL, now),
  parseDetail: (html, url, now) => parseDetail(html, PORTAL, url, now),
};

export function fetchListings(cfg: PluginConfig, deps: SourceDeps): Promise<SourceResult> {
  return collectListings(spec, cfg, deps);
}
