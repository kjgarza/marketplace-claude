// sources/http-immoscout24.ts — kept as it was: the plain client is usually refused (401/403),
// which is recorded as a blocked run. The reliable route is the Chrome hunt (Part C).
import type { PluginConfig, SearchCriteria } from "../types.ts";
import { parseDetail, parseImmoscoutAreaCount, parseSearchResults } from "../parse-listing.ts";
import { collectListings, PARSE_ERROR_MIN_HTML, type HttpSourceSpec, type SourceDeps, type SourceResult } from "./common.ts";

// ImmoScout24: district -> [Bezirk slug, Ortsteil slug]. The search path needs both:
// /Suche/de/berlin/berlin/<bezirk>/<ortsteil>/wohnung-mieten. Berlin-wide, Ortsteil-only and geocode
// URLs returned ImmoScout24's own 404 page (live check in Chrome, 2026-12-18).
// All six slugs verified live in Chrome, 2026-12-18.
const IS24_DISTRICT_SLUGS: Record<string, [string, string]> = {
  "Schöneberg":      ["tempelhof-schoeneberg", "schoeneberg"],
  "Kreuzberg":       ["friedrichshain-kreuzberg", "kreuzberg"],
  "Friedrichshain":  ["friedrichshain-kreuzberg", "friedrichshain"],
  "Prenzlauer Berg": ["pankow", "prenzlauer-berg"],
  "Charlottenburg":  ["charlottenburg-wilmersdorf", "charlottenburg"],
  "Wilmersdorf":     ["charlottenburg-wilmersdorf", "wilmersdorf"],
};

/** One search URL per configured district (deduplicated). No verified Berlin-wide URL exists, so districts without a slug are skipped (no URL, no hunt). */
export function searchUrls(criteria: SearchCriteria): string[] {
  const { districts = [], max_warm_rent_eur = 2000, min_rooms = 2, min_sqm = 55 } = criteria;
  const paths = districts.map((d) => IS24_DISTRICT_SLUGS[d]).filter((x): x is [string, string] => !!x)
    .map(([bezirk, ortsteil]) => `berlin/berlin/${bezirk}/${ortsteil}`);
  // Param order matches the URL verified in Chrome. pricetype=calculatedtotalrent filters on warm rent.
  const query = `price=-${max_warm_rent_eur}.0&pricetype=calculatedtotalrent&numberofrooms=${min_rooms}.0-&livingspace=${min_sqm}.0-&sorting=2`;
  return [...new Set(paths)].map((p) => `https://www.immobilienscout24.de/Suche/de/${p}/wohnung-mieten?${query}`);
}

/** Configured districts without a verified slug: no search covers them. */
export function unsearchedDistricts(criteria: SearchCriteria): string[] {
  return (criteria.districts ?? []).filter((d) => !IS24_DISTRICT_SLUGS[d]);
}

const PORTAL = "immoscout24";

const spec: HttpSourceSpec = {
  portal: PORTAL,
  searchUrls: (cfg) => searchUrls(cfg.search),
  unsearchedDistricts: (cfg) => unsearchedDistricts(cfg.search),
  areaCount: parseImmoscoutAreaCount,
  parseErrorMinHtml: PARSE_ERROR_MIN_HTML,
  parseCards: (html, now) => parseSearchResults(html, PORTAL, now),
  parseDetail: (html, url, now) => parseDetail(html, PORTAL, url, now),
};

export function fetchListings(cfg: PluginConfig, deps: SourceDeps): Promise<SourceResult> {
  return collectListings(spec, cfg, deps);
}
