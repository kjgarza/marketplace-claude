#!/usr/bin/env bun
import { fileURLToPath } from "node:url";
import { scrapeUrl } from './scrape.ts';
import { parseSearchResults, parseDetail } from './parse-listing.ts';
import { isSeen, recordRun } from './db.ts';
import { loadConfig } from './config.ts';
import { evaluatePortalHealth } from './health.ts';
import type { Listing, RawListing, SearchCriteria } from "./types.ts";
import { ingestListings } from './ingest.ts';
import { evaluatePrefs } from './prefs.ts';
import { fitScore } from './fit-score.ts';
import { footerLine, groupListings } from './report.ts';

const JSON_MODE = process.argv.includes('--json');
const HEALTH_MODE = process.argv.includes('--health');

// Portals whose search-result cards are already complete (no detail page to
// fetch). Only these skip parseDetail; others always fetch the detail page so
// description/sqm/rooms/images get populated.
const SEARCH_COMPLETE_PORTALS = new Set(['inberlinwohnen']);

// Kleinanzeigen: all Berlin (district filtering is client-side only per portal YAML)
const KA_LOCATION_ID = '3331';

// ImmoScout24: district slug for path-based URL (more reliable than geocodes for sub-districts)
const IS24_DISTRICT_SLUGS: Record<string, string | null> = {
  'Mitte':           'mitte',
  'Prenzlauer Berg': 'prenzlauer-berg',
  'Friedrichshain':  'friedrichshain',
  'Kreuzberg':       'kreuzberg',
  'Neukölln':        'neukoelln',
  'Schöneberg':      'schoeneberg',
  'Charlottenburg':  'charlottenburg',
  'Wilmersdorf':     'wilmersdorf',
  'Steglitz':        'steglitz',
  'Tempelhof':       'tempelhof',
  'default':         null, // null = search all Berlin
};

export function buildSearchUrl(portal: string, criteria: SearchCriteria): string {
  const {
    districts = ['Mitte'],
    max_warm_rent_eur = 2000,
    max_cold_rent_eur = 1600,
    min_rooms = 2,
    min_sqm = 55,
  } = criteria;

  if (portal === 'kleinanzeigen') {
    // Query-param format (path-based format is broken; wohnflaeche is post-filtered via scoreAgainstPrefs)
    const params = new URLSearchParams({
      locationId: KA_LOCATION_ID,
      categoryId: '203',
      sortingField: 'SORTING_DATE',
      sortingOrder: 'DESCENDING',
      maxPrice: String(max_warm_rent_eur),
      minRooms: String(min_rooms),
    });
    return `https://www.kleinanzeigen.de/s-wohnungen/k0?${params}`;
  }

  if (portal === 'immoscout24') {
    const district = districts[0] || "default";
    const slug = IS24_DISTRICT_SLUGS[district] ?? IS24_DISTRICT_SLUGS.default;
    const locationPath = slug ? `berlin/${slug}` : 'berlin';
    const params = new URLSearchParams({
      price: `-${max_cold_rent_eur}`,
      numberofrooms: `${min_rooms}.0-`,
      livingspace: `${min_sqm}.0-`,
      sorting: '2',
      pricetype: 'rentpermonth',
      realestatetype: 'apartment',
    });
    return `https://www.immobilienscout24.de/Suche/de/${locationPath}/wohnung-mieten?${params}`;
  }

  if (portal === 'inberlinwohnen') {
    // No server-side filtering — fetch the unfiltered first page and rely on
    // the existing scoreAgainstPrefs post-filter, same as every other portal.
    return 'https://www.inberlinwohnen.de/wohnungsfinder/';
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
}

export async function hunt(options: HuntOptions = {}): Promise<Listing[]> {
  const cfg = loadConfig();
  const portals = options.portals || cfg.portals.enabled;
  const jsonMode = options.jsonMode ?? JSON_MODE;
  const log = (msg: string) => { if (!jsonMode) console.log(msg); };

  const allNew: Listing[] = [];
  const errors: Array<{ portal?: string; message: string }> = [];
  const footers: string[] = [];

  for (const portal of portals) {
    log(`\n[hunt] Searching ${portal}...`);
    // One portal failing must not stop the others.
    try {
      const searchUrl = buildSearchUrl(portal, cfg.search);
      log(`[hunt] URL: ${searchUrl}`);

      const { html, tier, error } = await scrapeUrl(searchUrl);
      if (error || !html) {
        const message = error || 'empty html';
        errors.push({ portal, message });
        footers.push(`${portal} error: ${message}`);
        recordRun({ portal, tier, http_ok: 0, html_length: html?.length ?? null, cards_found: 0, new_count: 0, detail_ok: 0, detail_total: 0, field_presence: null, error: message });
        continue;
      }

      const cards = parseSearchResults(html, portal);
      const raws: RawListing[] = [];
      let detailOkCount = 0;
      for (const card of cards.slice(0, 20)) {
        if (!card.external_id || isSeen(card.portal, card.external_id)) continue;
        let listing: Listing = { ...card };
        // inberlinwohnen cards are complete and deep-link off-domain: no detail page.
        if (SEARCH_COMPLETE_PORTALS.has(portal)) {
          detailOkCount++;
        } else {
          const detail = await scrapeUrl(card.url);
          if (!detail.html || detail.html.length <= 200) continue; // stays unseen, retried next run
          listing = { ...card, ...parseDetail(detail.html, portal, card.url) };
          detailOkCount++;
        }
        raws.push({
          portal, url: listing.url, title: listing.title || '', external_id: listing.external_id,
          description: listing.description ?? null, cold_rent: listing.cold_rent ?? null,
          warm_rent: listing.warm_rent ?? null, sqm: listing.sqm ?? null, rooms: listing.rooms ?? null,
          district: listing.district ?? null, postcode: listing.postcode ?? null,
          published_at: listing.posted_at ?? null,
        });
      }

      const result = ingestListings(raws, { channel: 'http', portal }, cfg);
      for (const rej of result.rejected) errors.push({ portal, message: `rejected ${rej.url ?? '?'}: ${rej.reason}` });
      allNew.push(...result.new);
      footers.push(footerLine(portal, cards.length > 0 ? 'ok' : 'empty', cards.length, result.new));
      recordRun({
        portal, tier, http_ok: 1, html_length: html.length, cards_found: cards.length,
        new_count: result.new.length, detail_ok: detailOkCount, detail_total: raws.length,
        field_presence: result.new.length > 0 ? JSON.stringify(computeFieldPresence(result.new)) : null,
        error: null,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      errors.push({ portal, message });
      footers.push(`${portal} error: ${message}`);
      recordRun({ portal, tier: null, http_ok: 0, html_length: null, cards_found: 0, new_count: 0, detail_ok: 0, detail_total: 0, field_presence: null, error: message });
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
  hunt().catch(err => {
    if (!JSON_MODE) console.error('[hunt] Fatal:', err.message);
    else process.stdout.write(JSON.stringify({ new: [], counts: {}, errors: [{ message: err.message }] }) + '\n');
    process.exit(1);
  });
}
