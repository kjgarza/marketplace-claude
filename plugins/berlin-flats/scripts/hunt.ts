#!/usr/bin/env bun
import { fileURLToPath } from "node:url";
import { fetchPage as defaultFetchPage } from './scrape.ts';
import { parseSearchResults, parseDetail, parseImmoscoutAreaCount } from './parse-listing.ts';
import { matchDistrict } from './districts.ts';
import { getLastSuccessfulRunAt, isSeen, listDetailCandidates, markGone, recordRun } from './db.ts';
import { loadConfig } from './config.ts';
import { evaluatePortalHealth } from './health.ts';
import type { Listing, PluginConfig, RawListing, RunUrlRecord, ScrapeResult, SearchCriteria } from "./types.ts";
import { ingestListings } from './ingest.ts';
import { evaluatePrefs } from './prefs.ts';
import { categoryOptions, classifyCategory, detectWbs } from './extract.ts';
import { fitScore } from './fit-score.ts';
import { footerLine, groupListings } from './report.ts';

const JSON_MODE = process.argv.includes('--json');
const HEALTH_MODE = process.argv.includes('--health');
const portalFlag = process.argv.indexOf('--portal');
const CLI_PORTALS = portalFlag >= 0 && process.argv[portalFlag + 1] ? process.argv[portalFlag + 1].split(',') : undefined;

// Portals whose search-result cards are already complete (no detail page to
// fetch). Only these skip parseDetail; others always fetch the detail page so
// description/sqm/rooms/images get populated.
const SEARCH_COMPLETE_PORTALS = new Set(['inberlinwohnen']);

// Kleinanzeigen: page 1 of the rental category, default (newest-first) order. The sorted and
// price-filtered path forms (`/sortierung:*`, `/preis:*`) and the RSS feed are disallowed by
// robots.txt, so filtering happens client-side. Berlin-wide is location 3331; district pages
// come from the location links on the Berlin search page (probe of 2026-12-17).
const KA_BASE = 'https://www.kleinanzeigen.de/s-wohnung-mieten';
const KA_BERLIN = `${KA_BASE}/berlin/c203l3331`;
const KA_DISTRICT_PAGES: Record<string, string> = {
  'Schöneberg':      `${KA_BASE}/schoeneberg/c203l3443`,
  'Charlottenburg':  `${KA_BASE}/charlottenburg/c203l3332`,
  'Wilmersdorf':     `${KA_BASE}/wilmersdorf/c203l3532`,
  // Kleinanzeigen has no Ortsteil page for these: the Bezirk page covers them (postcodes filter the rest).
  'Kreuzberg':       `${KA_BASE}/friedrichshain-kreuzberg/c203l26918`,
  'Friedrichshain':  `${KA_BASE}/friedrichshain-kreuzberg/c203l26918`,
  'Prenzlauer Berg': `${KA_BASE}/pankow/c203l3464`,
  'Mitte':           `${KA_BASE}/mitte/c203l3518`,
  'Neukölln':        `${KA_BASE}/neukoelln/c203l3386`,
  'Steglitz':        `${KA_BASE}/steglitz/c203l3414`,
  'Tempelhof':       `${KA_BASE}/tempelhof/c203l3402`,
};

/**
 * Kleinanzeigen paging: after page 1 of a district, keep fetching `/seite:N/` until a regular
 * (non-promoted) card is already in state.db or older than the last successful run, so a first run
 * (or a run after a long gap) reaches past page 1 and a routine run stops at the first page that
 * shows an ad we already know. The cap is 5: a page
 * holds about 25 ads and the portal adds roughly 50-100 flat ads a day per district, so five pages
 * (~125 ads) cover a week-long gap while a fresh database costs at most 5 paced requests per
 * district (4 s apart, about 2 minutes for the whole run). `/seite:N/` is allowed by robots.txt;
 * price, size, room, sorting and radius URL filters are not, so none are used.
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

/** A page this large with zero parsed cards means the card markup changed, not that the search is empty. */
// A normal Kleinanzeigen search page is ~800 KB (probe 2026-12-18); an empty-result page is a few tens of KB.
export const PARSE_ERROR_MIN_HTML = 200_000;

/** At most this many detail pages are fetched per portal per run; the rest wait for the next run. */
export const MAX_DETAIL_FETCHES = 10;

// ImmoScout24: district -> [Bezirk slug, Ortsteil slug]. The search path needs both:
// /Suche/de/berlin/berlin/<bezirk>/<ortsteil>/wohnung-mieten. Berlin-wide, Ortsteil-only and geocode
// URLs returned ImmoScout24's own 404 page (live check in Chrome, 2026-12-18).
// All six slugs verified live in Chrome, 2026-12-18.
const IS24_DISTRICT_SLUGS: Record<string, [string, string]> = {
  'Schöneberg':      ['tempelhof-schoeneberg', 'schoeneberg'],
  'Kreuzberg':       ['friedrichshain-kreuzberg', 'kreuzberg'],
  'Friedrichshain':  ['friedrichshain-kreuzberg', 'friedrichshain'],
  'Prenzlauer Berg': ['pankow', 'prenzlauer-berg'],
  'Charlottenburg':  ['charlottenburg-wilmersdorf', 'charlottenburg'],
  'Wilmersdorf':     ['charlottenburg-wilmersdorf', 'wilmersdorf'],
};

/** One search URL per configured district (deduplicated); the whole city when none is usable. */
export function buildSearchUrls(portal: string, criteria: SearchCriteria): string[] {
  const {
    districts = [],
    max_warm_rent_eur = 2000,
    min_rooms = 2,
    min_sqm = 55,
  } = criteria;

  if (portal === 'kleinanzeigen') {
    const urls = districts.map((d) => KA_DISTRICT_PAGES[d]).filter((u): u is string => !!u);
    return [...new Set(urls.length ? urls : [KA_BERLIN])];
  }

  if (portal === 'immoscout24') {
    // No verified Berlin-wide URL exists, so districts without a slug are skipped (no URL, no hunt).
    const paths = districts.map((d) => IS24_DISTRICT_SLUGS[d]).filter((x): x is [string, string] => !!x)
      .map(([bezirk, ortsteil]) => `berlin/berlin/${bezirk}/${ortsteil}`);
    // Param order matches the URL verified in Chrome. pricetype=calculatedtotalrent filters on warm rent.
    const query = `price=-${max_warm_rent_eur}.0&pricetype=calculatedtotalrent&numberofrooms=${min_rooms}.0-&livingspace=${min_sqm}.0-&sorting=2`;
    return [...new Set(paths)].map((p) => `https://www.immobilienscout24.de/Suche/de/${p}/wohnung-mieten?${query}`);
  }

  if (portal === 'inberlinwohnen') {
    // No server-side filtering — fetch the unfiltered first page and rely on
    // the existing scoreAgainstPrefs post-filter, same as every other portal.
    return ['https://www.inberlinwohnen.de/wohnungsfinder/'];
  }

  throw new Error(`Unknown portal: ${portal}`);
}

// Fields tracked for the field-presence health signal — mirrors the keys
// declared as `extraction.detail.fields` in portals/<portal>.yaml.
const TRACKED_DETAIL_FIELDS = ['title', 'cold_rent', 'sqm', 'rooms', 'district', 'description', 'posted_at'] as const;

export function computeFieldPresence(listings: Listing[]): Record<string, number> {
  if (listings.length === 0) return {};
  const presence: Record<string, number> = {};
  for (const field of TRACKED_DETAIL_FIELDS) {
    const present = listings.filter((l) => {
      const value = l[field as keyof Listing];
      return value !== null && value !== undefined && value !== '';
    }).length;
    presence[field] = present / listings.length;
  }
  return presence;
}

export function scoreAgainstPrefs(listing: Listing, prefs: SearchCriteria): number {
  return evaluatePrefs(listing, prefs).status === "reject" ? -1 : 100;
}

interface HuntOptions {
  portals?: string[];
  jsonMode?: boolean;
  cfg?: PluginConfig;
  /** Injected in tests; defaults to the paced, identifying client. */
  fetchPage?: (url: string) => Promise<ScrapeResult>;
  now?: () => Date;
}

type RunStatus = 'ok' | 'empty' | 'blocked' | 'error' | 'parse_error';

function toRaw(l: Listing, hasDetail?: boolean): RawListing {
  return {
    portal: l.portal, url: l.url, title: l.title || '', external_id: l.external_id,
    description: l.description ?? null, cold_rent: l.cold_rent ?? null,
    warm_rent: l.warm_rent ?? null, sqm: l.sqm ?? null, rooms: l.rooms ?? null,
    district: l.district ?? null, postcode: l.postcode ?? null,
    published_at: l.posted_at ?? null,
    ...(hasDetail === undefined ? {} : { has_detail: hasDetail }),
  };
}

/** Detail fields override card fields, but only where the detail page actually has a value. */
function mergeDetail(card: Listing, detail: Listing): Listing {
  const out: Listing = { ...card };
  for (const [k, v] of Object.entries(detail)) {
    if (k === 'external_id' || k === 'url') continue;
    if (v !== null && v !== undefined && v !== '') (out as unknown as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** True when card data alone already rules the listing out: it needs no detail page. */
function rejectedByCard(card: Listing, cfg: PluginConfig): boolean {
  if (classifyCategory(card.title, card.description, categoryOptions(cfg.profile)) !== 'flat') return true;
  if (detectWbs(card.title, card.description) && cfg.profile.wbs !== true) return true;
  return evaluatePrefs(card, cfg.search).status === 'reject';
}

export async function hunt(options: HuntOptions = {}): Promise<Listing[]> {
  const cfg = options.cfg ?? loadConfig();
  const portals = options.portals || cfg.portals.enabled;
  const jsonMode = options.jsonMode ?? JSON_MODE;
  const fetchPage = options.fetchPage ?? defaultFetchPage;
  const nowFn = options.now ?? (() => new Date());
  const log = (msg: string) => { if (!jsonMode) console.log(msg); };

  const allNew: Listing[] = [];
  const errors: Array<{ portal?: string; message: string }> = [];
  const footers: string[] = [];

  for (const portal of portals) {
    log(`\n[hunt] Searching ${portal}...`);
    const started = Date.now();
    // One portal failing must not stop the others.
    try {
      const now = nowFn();
      const searchUrls = buildSearchUrls(portal, cfg.search);
      const since = getLastSuccessfulRunAt(portal);

      // 1. Search pages: one per district, paced by the client. Stop at the first wall.
      const byId = new Map<string, Listing>();
      let states: Array<'ok' | 'blocked' | 'error'> = [];
      let lastStatus: number | null = null;
      let htmlLength = 0;
      let maxPageLength = 0;
      let searchError: string | null = null;
      const urlRuns: RunUrlRecord[] = [];
      search: for (const searchUrl of searchUrls) {
        for (let page = 1; ; page++) {
          const url = pageUrl(searchUrl, page);
          log(`[hunt] URL: ${url}`);
          const res = await fetchPage(url);
          states.push(res.state);
          lastStatus = res.status;
          if (res.state !== 'ok' || !res.html) {
            searchError = res.error ?? `${res.state}`;
            urlRuns.push({ url, page, cards: 0, new: 0, already_seen: 0 });
            if (res.state === 'blocked') break search;
            break;
          }
          htmlLength += res.html.length;
          maxPageLength = Math.max(maxPageLength, res.html.length);
          const pageCards = parseSearchResults(res.html, portal, now);
          const unseen = pageCards.filter((c) => !isSeen(portal, c.external_id)).length;
          urlRuns.push({ url, page, cards: pageCards.length, new: unseen, already_seen: pageCards.length - unseen });
          const areaCount = portal === 'immoscout24' ? parseImmoscoutAreaCount(res.html) : null;
          // "Weitere Treffer in angrenzenden Regionen" cards are outside the searched area: they stay only when
          // their own district is a configured one. One expose ID is kept once per run, in-area copy preferred.
          let spill = 0, spillDropped = 0;
          for (const card of pageCards) {
            if (!card.external_id) continue;
            if (card.spillover) {
              spill++;
              if (matchDistrict(cfg.search.districts, card) !== 'match') { spillDropped++; continue; }
            }
            const prev = byId.get(card.external_id);
            if (!prev || (prev.spillover && !card.spillover)) byId.set(card.external_id, card);
          }
          if (areaCount !== null || spill > 0) {
            log(`[hunt] page: ${pageCards.length} cards, in-area count ${areaCount ?? '?'}, spillover ${spill} (${spillDropped} dropped)`);
          }
          if (portal !== 'kleinanzeigen' || !shouldFetchNextPage(portal, pageCards, page, isSeen, KA_MAX_PAGES, since)) break;
        }
      }
      const cards = [...byId.values()];

      let status: RunStatus;
      if (cards.length > 0) status = 'ok';
      else if (states.includes('blocked')) status = 'blocked';
      else if (states.includes('error') && !states.includes('ok')) status = 'error';
      else if (maxPageLength > PARSE_ERROR_MIN_HTML) status = 'parse_error';
      else status = 'empty';

      if (cards.length === 0) {
        const fetched = status === 'empty' || status === 'parse_error';
        const message = status === 'empty' ? null
          : status === 'parse_error' ? `fetched a ${maxPageLength}-byte page but parsed 0 cards: the card markup probably changed`
          : (searchError ?? status);
        if (message) errors.push({ portal, message });
        footers.push(status === 'empty' ? footerLine(portal, 'empty', 0, []) : `${portal} ${status}: ${message}`);
        recordRun({
          portal, tier: fetched ? 1 : 0, http_ok: fetched ? 1 : 0, html_length: htmlLength || null,
          cards_found: 0, new_count: 0, detail_ok: 0, detail_total: 0, field_presence: null, error: message,
          channel: 'http', status, http_status: lastStatus, duration_ms: Date.now() - started, urls: urlRuns,
        });
        continue;
      }

      // 2. Detail pages: new cards first, then listings still waiting from earlier runs.
      const raws: RawListing[] = [];
      let budget = MAX_DETAIL_FETCHES;
      let detailOk = 0;
      let detailFailed = 0;
      let detailBlocked: string | null = null;

      const fetchDetail = async (url: string): Promise<{ detail: Listing | null; status: number | null }> => {
        budget--;
        const res = await fetchPage(url);
        if (res.state === 'blocked') { detailBlocked = res.error ?? 'blocked'; budget = 0; }
        if (res.state !== 'ok' || res.html.length <= 200) { detailFailed++; return { detail: null, status: res.status }; }
        detailOk++;
        return { detail: parseDetail(res.html, portal, url, now), status: res.status };
      };

      for (const card of cards) {
        if (isSeen(card.portal, card.external_id)) continue;
        // inberlinwohnen cards are complete and deep-link off-domain: no detail page.
        if (SEARCH_COMPLETE_PORTALS.has(portal) || rejectedByCard(card, cfg)) { raws.push(toRaw(card)); continue; }
        if (budget <= 0) { raws.push(toRaw(card, false)); continue; }
        const { detail } = await fetchDetail(card.url);
        if (!detail) continue; // failed or blocked: the listing stays unseen and is retried next run
        raws.push(toRaw(mergeDetail(card, detail), true));
      }

      if (!SEARCH_COMPLETE_PORTALS.has(portal) && budget > 0) {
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

      const result = ingestListings(raws, { channel: 'http', portal }, cfg, now);
      for (const rej of result.rejected) errors.push({ portal, message: `rejected ${rej.url ?? '?'}: ${rej.reason}` });
      if (detailBlocked) errors.push({ portal, message: `detail pages blocked: ${detailBlocked}` });
      allNew.push(...result.new);
      const extra = ` [pages: ${urlRuns.length}, details: ${detailOk} fetched, ${detailFailed} failed${detailBlocked ? ', blocked' : ''}]`;
      footers.push(footerLine(portal, 'ok', cards.length, result.new) + extra);
      recordRun({
        portal, tier: 1, http_ok: 1, html_length: htmlLength, cards_found: cards.length,
        new_count: result.new.length, detail_ok: detailOk, detail_total: detailOk + detailFailed,
        field_presence: result.new.length > 0 ? JSON.stringify(computeFieldPresence(result.new)) : null,
        error: detailBlocked ? `detail pages blocked: ${detailBlocked}` : null,
        channel: 'http', status: 'ok', http_status: lastStatus, duration_ms: Date.now() - started, urls: urlRuns,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      errors.push({ portal, message });
      footers.push(`${portal} error: ${message}`);
      recordRun({
        portal, tier: 0, http_ok: 0, html_length: null, cards_found: 0, new_count: 0, detail_ok: 0, detail_total: 0,
        field_presence: null, error: message, channel: 'http', status: 'error', http_status: null, duration_ms: Date.now() - started,
      });
    }
  }

  if (HEALTH_MODE) {
    const health = portals.map((portal) => evaluatePortalHealth(portal));
    process.stdout.write(JSON.stringify({ health }, null, 2) + '\n');
  }

  const groups = groupListings(allNew);
  const counts: Record<string, number> = {};
  for (const l of allNew) counts[l.verdict ?? 'pending'] = (counts[l.verdict ?? 'pending'] ?? 0) + 1;

  if (jsonMode) {
    process.stdout.write(JSON.stringify({ new: allNew, groups, counts, footers, errors }, null, 2) + '\n');
  } else {
    const show = (title: string, rows: Listing[]) => {
      console.log(`\n== ${title} (${rows.length}) ==`);
      for (const l of rows.sort((a, b) => fitScore(b, cfg).score - fitScore(a, cfg).score)) {
        const rent = l.warm_rent ? `warm €${l.warm_rent}` : l.cold_rent ? `cold €${l.cold_rent}` : 'rent ?';
        console.log(`  [${fitScore(l, cfg).score}] ${l.title} | ${rent} | ${l.sqm ?? '?'} m² | ${l.rooms ?? '?'} rooms | ${l.district ?? '?'} ${l.postcode ?? ''} | ${l.portal}${l.reject_reason ? ` | ${l.reject_reason}` : ''}\n      ${l.url}`);
      }
    };
    show('Matches', groups.matches);
    show('Near misses', groups.near_misses);
    show('Incomplete', groups.incomplete);
    console.log('');
    for (const f of footers) console.log(`[hunt] ${f}`);
  }

  return [...groups.matches, ...groups.near_misses, ...groups.incomplete];
}

// CLI entry point
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  hunt({ portals: CLI_PORTALS }).catch(err => {
    if (!JSON_MODE) console.error('[hunt] Fatal:', err.message);
    else process.stdout.write(JSON.stringify({ new: [], counts: {}, errors: [{ message: err.message }] }) + '\n');
    process.exit(1);
  });
}
