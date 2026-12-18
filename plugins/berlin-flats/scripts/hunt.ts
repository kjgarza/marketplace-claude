#!/usr/bin/env bun
import { fileURLToPath } from "node:url";
import { fetchPage as defaultFetchPage } from './scrape.ts';
import { recordRun } from './db.ts';
import { loadConfig } from './config.ts';
import { evaluatePortalHealth } from './health.ts';
import type { Listing, PluginConfig, ScrapeResult, SearchCriteria } from "./types.ts";
import { ingestListings } from './ingest.ts';
import { evaluatePrefs } from './prefs.ts';
import { fitScore } from './fit-score.ts';
import { footerLine, groupListings } from './report.ts';
import { BROWSER_ONLY, SOURCES } from './sources/index.ts';
import { MAX_DETAIL_FETCHES, PARSE_ERROR_MIN_HTML } from './sources/common.ts';
import { KA_MAX_PAGES, pageUrl, searchUrls as kleinanzeigenUrls, shouldFetchNextPage } from './sources/http-kleinanzeigen.ts';
import { searchUrls as immoscoutUrls } from './sources/http-immoscout24.ts';
import { SEARCH_URL as DEGEWO_URL } from './sources/http-degewo.ts';
import { SEARCH_URL as GESOBAU_URL } from './sources/http-gesobau.ts';
import { SEARCH_URL as WBM_URL } from './sources/http-wbm.ts';

export { KA_MAX_PAGES, MAX_DETAIL_FETCHES, PARSE_ERROR_MIN_HTML, pageUrl, shouldFetchNextPage };

const JSON_MODE = process.argv.includes('--json');
const HEALTH_MODE = process.argv.includes('--health');
const portalFlag = process.argv.indexOf('--portal');
const CLI_PORTALS = portalFlag >= 0 && process.argv[portalFlag + 1] ? process.argv[portalFlag + 1].split(',') : undefined;

const MOVED_TO_CHROME = (portal: string) => `${portal} moved to the Chrome hunt (Part C): it refuses plain HTTP clients`;

/** Search URLs per portal. Municipal companies have one fixed URL; pagination links come from the page itself. */
export function buildSearchUrls(portal: string, criteria: SearchCriteria): string[] {
  if (portal === 'kleinanzeigen') return kleinanzeigenUrls(criteria);
  if (portal === 'immoscout24') return immoscoutUrls(criteria);
  if (portal === 'degewo') return [DEGEWO_URL];
  if (portal === 'gesobau') return [GESOBAU_URL];
  if (portal === 'wbm') return [WBM_URL];
  if (BROWSER_ONLY.has(portal)) throw new Error(MOVED_TO_CHROME(portal));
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
      const fetchListings = SOURCES[portal];
      if (!fetchListings) throw new Error(BROWSER_ONLY.has(portal) ? MOVED_TO_CHROME(portal) : `Unknown portal: ${portal}`);
      const now = nowFn();
      const src = await fetchListings(cfg, { fetchPage, now, log });

      if (src.cards === 0) {
        const fetched = src.status === 'empty' || src.status === 'parse_error';
        const message = src.status === 'empty' ? null : (src.error ?? src.status);
        if (message) errors.push({ portal, message });
        footers.push(src.status === 'empty' ? footerLine(portal, 'empty', 0, []) : `${portal} ${src.status}: ${message}`);
        recordRun({
          portal, tier: fetched ? 1 : 0, http_ok: fetched ? 1 : 0, html_length: src.html_length || null,
          cards_found: 0, new_count: 0, detail_ok: 0, detail_total: 0, field_presence: null, error: message,
          channel: 'http', status: src.status, http_status: src.http_status, duration_ms: Date.now() - started, urls: src.urls,
        });
        continue;
      }

      const result = ingestListings(src.raw, { channel: 'http', portal }, cfg, now);
      for (const rej of result.rejected) errors.push({ portal, message: `rejected ${rej.url ?? '?'}: ${rej.reason}` });
      if (src.detail_blocked) errors.push({ portal, message: `detail pages blocked: ${src.detail_blocked}` });
      allNew.push(...result.new);
      const extra = ` [pages: ${src.urls.length}, details: ${src.detail_ok} fetched, ${src.detail_failed} failed${src.detail_blocked ? ', blocked' : ''}${src.search_note ? `; ${src.search_note}` : ''}]`;
      footers.push(footerLine(portal, 'ok', src.cards, result.new) + extra);
      recordRun({
        portal, tier: 1, http_ok: 1, html_length: src.html_length, cards_found: src.cards,
        new_count: result.new.length, detail_ok: src.detail_ok, detail_total: src.detail_ok + src.detail_failed,
        field_presence: result.new.length > 0 ? JSON.stringify(computeFieldPresence(result.new)) : null,
        error: src.detail_blocked ? `detail pages blocked: ${src.detail_blocked}` : (src.search_note ?? null),
        channel: 'http', status: 'ok', http_status: src.http_status, duration_ms: Date.now() - started, urls: src.urls,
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
