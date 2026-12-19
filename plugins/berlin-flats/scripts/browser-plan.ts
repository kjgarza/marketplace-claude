#!/usr/bin/env bun
// browser-plan.ts — what the Chrome hunt visits: one search URL per portal and district, built from
// config/config.toml, plus the fixed extraction recipe to run on each page.
//
// Usage:
//   bun scripts/browser-plan.ts                       # all portals in [portals].browser (JSON)
//   bun scripts/browser-plan.ts immoscout24 immowelt  # only these
//   bun scripts/browser-plan.ts --text                # one "portal | district | url | recipe" line each
//   bun scripts/browser-plan.ts --built               # ignore stored saved searches
//
// A portal with saved searches stored by saved-searches.ts (its own alerts, issue #66) is swept from
// those URLs instead: they carry the postcode lists the portal accepts, so postcodes outside the six
// mapped Ortsteile (Wedding, Treptow, Friedenau) are covered too. `district` then holds the saved
// search's label. Ingest still applies the config filters to every row.
//
// Claude never composes these URLs; it navigates to them as printed.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { PluginConfig, SearchCriteria } from "./types.ts";
import { DEFAULT_NEAR_MISS_RENT_PCT, DEFAULT_NEAR_MISS_SIZE_PCT } from "./prefs.ts";
import { searchUrls as immoscoutUrls } from "./sources/http-immoscout24.ts";
import type { SavedSearchStore } from "./saved-searches.ts";

const __dir = dirname(fileURLToPath(import.meta.url));

export const BROWSER_PORTALS = ["immoscout24", "immowelt", "inberlinwohnen"] as const;
export type BrowserPortal = (typeof BROWSER_PORTALS)[number];

export interface PlanEntry { portal: BrowserPortal; district: string | null; url: string; recipe: string; source: "saved" | "built" }

// Immowelt search URL: the AVIV /classified-search page, which honours these query parameters
// (verified live 2026-12-18: Schöneberg went from 278 to 74 results, all within the limits, sorted
// "Aktuellste Angebote"): priceMax (the card's Kaltmiete), spaceMin, numberOfRoomsMin, order=DateDesc.
// roomsMin is ignored, and the /suche/berlin-<slug>/... pages drop any query on redirect.
// Location ids are Immowelt's own Ortsteil ids (each checked live: page title names the district and
// the card postcodes fall inside it).
const IMMOWELT_LOCATIONS: Record<string, string> = {
  "Schöneberg": "NBH2DE91302112",
  "Kreuzberg": "NBH2DE91302090",
  "Friedrichshain": "NBH2DE91302026",
  "Prenzlauer Berg": "NBH2DE91302099",
  "Charlottenburg": "NBH2DE91302007",
  "Wilmersdorf": "NBH2DE91302130",
};

/**
 * The page is widened by the near-miss bands, so near misses still reach ingest, which applies the
 * exact limits. Rent: Immowelt filters on the card price, which is the Kaltmiete.
 */
export function immoweltUrl(search: SearchCriteria, district: string): string | null {
  const location = IMMOWELT_LOCATIONS[district];
  if (!location) return null;
  const q = new URLSearchParams({ distributionTypes: "Rent", estateTypes: "Apartment", locations: location });
  const rentCap = search.max_cold_rent_eur ?? search.max_warm_rent_eur;
  if (rentCap) q.set("priceMax", String(Math.ceil(rentCap * (1 + (search.near_miss_rent_pct ?? DEFAULT_NEAR_MISS_RENT_PCT)))));
  if (search.min_sqm) q.set("spaceMin", String(Math.floor(search.min_sqm * (1 - (search.near_miss_size_pct ?? DEFAULT_NEAR_MISS_SIZE_PCT)))));
  if (search.min_rooms) q.set("numberOfRoomsMin", String(search.min_rooms));
  q.set("order", "DateDesc");
  return `https://www.immowelt.de/classified-search?${q.toString()}`;
}

// inberlinwohnen lists all seven municipal landlords on one page, newest first, with no verified
// district filter in the URL: one page for the whole city.
const INBERLINWOHNEN_URL = "https://www.inberlinwohnen.de/wohnungsfinder/";

export function recipePath(portal: string): string {
  return join(__dir, "browser-recipes", `${portal}.js`);
}

export function buildPlan(cfg: PluginConfig, only: string[] = [], saved: SavedSearchStore | null = null): PlanEntry[] {
  const portals = (cfg.portals.browser?.length ? cfg.portals.browser : [...BROWSER_PORTALS])
    .filter((p): p is BrowserPortal => (BROWSER_PORTALS as readonly string[]).includes(p))
    .filter((p) => !only.length || only.includes(p));
  const districts = cfg.search.districts ?? [];
  const plan: PlanEntry[] = [];
  for (const portal of portals) {
    const recipe = recipePath(portal);
    const stored = portal === "inberlinwohnen" ? [] : (saved?.portals[portal] ?? []);
    if (stored.length) {
      for (const s of stored) plan.push({ portal, district: s.label, url: s.url, recipe, source: "saved" });
    } else if (portal === "immoscout24") {
      // searchUrls skips districts without a verified slug and returns one URL per mapped district, in order.
      const mapped = districts.filter((d) => immoscoutUrls({ ...cfg.search, districts: [d] }).length > 0);
      mapped.forEach((d) => plan.push({ portal, district: d, url: immoscoutUrls({ ...cfg.search, districts: [d] })[0], recipe, source: "built" }));
    } else if (portal === "immowelt") {
      for (const d of districts) {
        const url = immoweltUrl(cfg.search, d);
        if (url) plan.push({ portal, district: d, url, recipe, source: "built" });
      }
    } else {
      plan.push({ portal, district: null, url: INBERLINWOHNEN_URL, recipe, source: "built" });
    }
  }
  return plan;
}

if (import.meta.main) {
  const { loadConfig } = await import("./config.ts");
  const args = process.argv.slice(2);
  const text = args.includes("--text");
  const only = args.filter((a) => !a.startsWith("--"));
  const { loadSavedSearches } = await import("./saved-searches.ts");
  const bad = only.filter((p) => !(BROWSER_PORTALS as readonly string[]).includes(p));
  if (bad.length) {
    console.error(`Unknown browser portal: ${bad.join(", ")}. Known: ${BROWSER_PORTALS.join(", ")}`);
    process.exit(1);
  }
  const plan = buildPlan(loadConfig(), only, args.includes("--built") ? null : loadSavedSearches());
  if (text) for (const e of plan) console.log(`${e.portal} | ${e.source} | ${e.district ?? "-"} | ${e.url} | ${e.recipe}`);
  else process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
}
