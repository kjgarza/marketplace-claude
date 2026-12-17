// sources/http-kleinanzeigen.ts — Kleinanzeigen over plain HTTP: one search page per configured
// district, then detail pages within the budget.
import type { PluginConfig, SearchCriteria } from "../types.ts";
import { parseDetail, parseSearchResults } from "../parse-listing.ts";
import { collectListings, type HttpSourceSpec, type SourceDeps, type SourceResult } from "./common.ts";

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
};

/** One search URL per configured district (deduplicated); the whole city when none is usable. */
export function searchUrls(criteria: SearchCriteria): string[] {
  const urls = (criteria.districts ?? []).map((d) => KA_DISTRICT_PAGES[d]).filter((u): u is string => !!u);
  return [...new Set(urls.length ? urls : [KA_BERLIN])];
}

const PORTAL = "kleinanzeigen";

const spec: HttpSourceSpec = {
  portal: PORTAL,
  searchUrls: (cfg) => searchUrls(cfg.search),
  parseCards: (html, now) => parseSearchResults(html, PORTAL, now),
  parseDetail: (html, url, now) => parseDetail(html, PORTAL, url, now),
};

export function fetchListings(cfg: PluginConfig, deps: SourceDeps): Promise<SourceResult> {
  return collectListings(spec, cfg, deps);
}
