// sources/http-immoscout24.ts — kept as it was: the plain client is usually refused (401/403),
// which is recorded as a blocked run. The reliable route is the Chrome hunt (Part C).
import type { PluginConfig, SearchCriteria } from "../types.ts";
import { parseDetail, parseSearchResults } from "../parse-listing.ts";
import { collectListings, type HttpSourceSpec, type SourceDeps, type SourceResult } from "./common.ts";

// District slug for the path-based URL (more reliable than geocodes for sub-districts).
const IS24_DISTRICT_SLUGS: Record<string, string> = {
  "Mitte":           "mitte",
  "Prenzlauer Berg": "prenzlauer-berg",
  "Friedrichshain":  "friedrichshain",
  "Kreuzberg":       "kreuzberg",
  "Neukölln":        "neukoelln",
  "Schöneberg":      "schoeneberg",
  "Charlottenburg":  "charlottenburg",
  "Wilmersdorf":     "wilmersdorf",
  "Steglitz":        "steglitz",
  "Tempelhof":       "tempelhof",
};

export function searchUrls(criteria: SearchCriteria): string[] {
  const { districts = [], max_cold_rent_eur = 1600, min_rooms = 2, min_sqm = 55 } = criteria;
  const slugs = districts.map((d) => IS24_DISTRICT_SLUGS[d]).filter((x): x is string => !!x);
  const locations = slugs.length ? [...new Set(slugs)].map((slug) => `berlin/${slug}`) : ["berlin"];
  return locations.map((locationPath) => {
    const params = new URLSearchParams({
      price: `-${max_cold_rent_eur}`,
      numberofrooms: `${min_rooms}.0-`,
      livingspace: `${min_sqm}.0-`,
      sorting: "2",
      pricetype: "rentpermonth",
      realestatetype: "apartment",
    });
    return `https://www.immobilienscout24.de/Suche/de/${locationPath}/wohnung-mieten?${params}`;
  });
}

const PORTAL = "immoscout24";

const spec: HttpSourceSpec = {
  portal: PORTAL,
  searchUrls: (cfg) => searchUrls(cfg.search),
  parseCards: (html, now) => parseSearchResults(html, PORTAL, now),
  parseDetail: (html, url, now) => parseDetail(html, PORTAL, url, now),
};

export function fetchListings(cfg: PluginConfig, deps: SourceDeps): Promise<SourceResult> {
  return collectListings(spec, cfg, deps);
}
