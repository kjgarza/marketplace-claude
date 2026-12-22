#!/usr/bin/env bun
// browser-plan.ts — what the Chrome hunt visits, per portal, as tiers tried in order (issue #66):
//
//   1. saved   the portal's own saved searches (alerts). An opener recipe, run on the portal's
//              saved-search page, lists them (labels only) and opens search n itself, in the page:
//              the search URL never leaves the page, so the extension's URL redaction stays intact.
//   2. mirror  the same searches rebuilt from config postcodes (Immowelt: postcode -> location id;
//              ImmoScout24: one drawn-area search from vendored postcode outlines, is24-shape.ts).
//   3. built   one search per configured district (the pre-#66 plan).
//
// A tier is used when it yields at least one page with status "ok"; otherwise the next tier runs.
// Ingest applies the config filters to every row, whatever tier found it.
//
// Usage:
//   bun scripts/browser-plan.ts                       # all portals in [portals].browser (JSON)
//   bun scripts/browser-plan.ts immoscout24 immowelt  # only these
//   bun scripts/browser-plan.ts --text                # one "portal | tier | label | url-or-page | recipe" line each
//
// Claude never composes these URLs; it navigates to them as printed.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { PluginConfig, SearchCriteria } from "./types.ts";
import { DEFAULT_NEAR_MISS_RENT_PCT, DEFAULT_NEAR_MISS_SIZE_PCT } from "./prefs.ts";
import { searchUrls as immoscoutUrls, unsearchedDistricts as immoscoutUnsearched } from "./sources/http-immoscout24.ts";
import { immoscoutMirrorUrl } from "./is24-shape.ts";

const __dir = dirname(fileURLToPath(import.meta.url));

export const BROWSER_PORTALS = ["immoscout24", "immowelt", "inberlinwohnen"] as const;
export type BrowserPortal = (typeof BROWSER_PORTALS)[number];

export interface PlanEntry { portal: BrowserPortal; district: string | null; url: string; recipe: string }

export type Tier = "saved" | "mirror" | "built";
export interface SavedTier { tier: "saved"; page: string; open_recipe: string }
export interface UrlTier { tier: "mirror" | "built"; entries: PlanEntry[] }
export interface PortalPlan { portal: BrowserPortal; recipe: string; tiers: (SavedTier | UrlTier)[]; unmapped_postcodes?: string[]; unmapped_districts?: string[] }

// The portals' saved-search pages (logged-in Chrome). The opener recipe lists and opens the searches.
const SAVED_SEARCH_PAGES: Partial<Record<BrowserPortal, string>> = {
  immowelt: "https://www.immowelt.de/nutzerportal/gespeicherte-suchen",
  immoscout24: "https://www.immobilienscout24.de/savedsearch/myscout/manage",
};

// Immowelt postcode location ids. Resolved 2026-12-19 through the public autocomplete the search
// page uses (POST /search-mfe-bff/autocomplete {"text":"<plz>","limit":10,"placeTypes":["POCO"],
// "locale":"de","country":"DE"}, taking the entry labelled "<plz> (Berlin)"); 10963 and 12435 were
// checked by page title. Ids are not ordered by postcode: look a new one up, never guess it.
export const IMMOWELT_POSTCODES: Record<string, string> = {
  "10247": "POCODE199", "10407": "POCODE309", "10585": "POCODE263", "10587": "POCODE221",
  "10625": "POCODE269", "10627": "POCODE212", "10717": "POCODE918", "10777": "POCODE265",
  "10783": "POCODE919", "10823": "POCODE211", "10825": "POCODE923", "10827": "POCODE267",
  "10961": "POCODE372", "10963": "POCODE268", "10965": "POCODE222", "10997": "POCODE191",
  "10999": "POCODE213", "12161": "POCODE385", "12435": "POCODE185", "13347": "POCODE934",
  "13353": "POCODE936", "14057": "POCODE197", "14059": "POCODE274",
  // Seen in the same responses; tier C / off-Ring postcodes commented out in config.toml.
  "10245": "POCODE362", "10249": "POCODE367", "10405": "POCODE202", "10435": "POCODE310",
  "10437": "POCODE311", "10779": "POCODE266", "10829": "POCODE924", "10967": "POCODE223",
  "13349": "POCODE935", "13351": "POCODE240",
};
// Immowelt refused to save a search with 12 postcodes ("Suchgebiet zu groß") and saved 6, so a
// mirror search holds at most 6, like the user's alerts.
const IMMOWELT_MAX_LOCATIONS = 6;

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

/**
 * Mirror of the user's Immowelt alerts: config postcodes in config order, 6 per search, with the
 * alerts' filters (no swaps or new-build projects, no WBS). Postcodes without a known id are returned
 * as `unmapped` and left out, never guessed.
 */
export function immoweltMirrorUrls(search: SearchCriteria): { urls: { label: string; url: string }[]; unmapped: string[] } {
  const postcodes = search.postcodes ?? [];
  const unmapped = postcodes.filter((p) => !IMMOWELT_POSTCODES[p]);
  const mapped = postcodes.filter((p) => IMMOWELT_POSTCODES[p]);
  const urls: { label: string; url: string }[] = [];
  for (let i = 0; i < mapped.length; i += IMMOWELT_MAX_LOCATIONS) {
    const group = mapped.slice(i, i + IMMOWELT_MAX_LOCATIONS);
    const q = new URLSearchParams({
      distributionTypes: "Rent", estateTypes: "Apartment", projectTypes: "Stock", certificateOfEligibilityNeeded: "No",
      locations: group.map((p) => IMMOWELT_POSTCODES[p]).join(","),
    });
    const rentCap = search.max_cold_rent_eur ?? search.max_warm_rent_eur;
    if (rentCap) q.set("priceMax", String(Math.ceil(rentCap * (1 + (search.near_miss_rent_pct ?? DEFAULT_NEAR_MISS_RENT_PCT)))));
    if (search.min_sqm) q.set("spaceMin", String(Math.floor(search.min_sqm * (1 - (search.near_miss_size_pct ?? DEFAULT_NEAR_MISS_SIZE_PCT)))));
    if (search.min_rooms) q.set("numberOfRoomsMin", String(search.min_rooms));
    q.set("order", "DateDesc");
    urls.push({ label: group.length > 1 ? `${group[0]} (+${group.length - 1})` : group[0], url: `https://www.immowelt.de/classified-search?${q.toString()}` });
  }
  return { urls, unmapped };
}

export function savedOpenRecipePath(portal: string): string {
  return join(__dir, "browser-recipes", `${portal}-saved-open.js`);
}

// inberlinwohnen lists all seven municipal landlords on one page, newest first, with no verified
// district filter in the URL: one page for the whole city.
const INBERLINWOHNEN_URL = "https://www.inberlinwohnen.de/wohnungsfinder/";

export function recipePath(portal: string): string {
  return join(__dir, "browser-recipes", `${portal}.js`);
}

export function buildPlan(cfg: PluginConfig, only: string[] = []): PlanEntry[] {
  const portals = (cfg.portals.browser?.length ? cfg.portals.browser : [...BROWSER_PORTALS])
    .filter((p): p is BrowserPortal => (BROWSER_PORTALS as readonly string[]).includes(p))
    .filter((p) => !only.length || only.includes(p));
  const districts = cfg.search.districts ?? [];
  const plan: PlanEntry[] = [];
  for (const portal of portals) {
    const recipe = recipePath(portal);
    if (portal === "immoscout24") {
      // searchUrls skips districts without a verified slug and returns one URL per mapped district, in order.
      const mapped = districts.filter((d) => immoscoutUrls({ ...cfg.search, districts: [d] }).length > 0);
      mapped.forEach((d) => plan.push({ portal, district: d, url: immoscoutUrls({ ...cfg.search, districts: [d] })[0], recipe }));
    } else if (portal === "immowelt") {
      for (const d of districts) {
        const url = immoweltUrl(cfg.search, d);
        if (url) plan.push({ portal, district: d, url, recipe });
      }
    } else {
      plan.push({ portal, district: null, url: INBERLINWOHNEN_URL, recipe });
    }
  }
  return plan;
}

/** The tiers per portal, in the order the hunt tries them. inberlinwohnen has no alerts: built only. */
export function buildTieredPlan(cfg: PluginConfig, only: string[] = []): PortalPlan[] {
  const built = buildPlan(cfg, only);
  // Every selected portal gets a plan, even one whose districts are all unmapped (it still has saved/mirror tiers).
  const wanted = (cfg.portals.browser?.length ? cfg.portals.browser : [...BROWSER_PORTALS])
    .filter((p): p is BrowserPortal => (BROWSER_PORTALS as readonly string[]).includes(p))
    .filter((p) => !only.length || only.includes(p));
  return wanted.map((portal) => {
    const tiers: (SavedTier | UrlTier)[] = [];
    const page = SAVED_SEARCH_PAGES[portal];
    if (page) tiers.push({ tier: "saved", page, open_recipe: savedOpenRecipePath(portal) });
    let unmapped: string[] | undefined;
    // Only the built tier searches by district.
    let unmappedDistricts: string[] = [];
    if (portal === "immoscout24") {
      unmappedDistricts = immoscoutUnsearched(cfg.search);
      const m = immoscoutMirrorUrl(cfg.search);
      unmapped = m.unmapped;
      if (m.url) tiers.push({ tier: "mirror", entries: [{ portal, district: m.label, url: m.url, recipe: recipePath(portal) }] });
    } else if (portal === "immowelt") {
      unmappedDistricts = (cfg.search.districts ?? []).filter((d) => !IMMOWELT_LOCATIONS[d]);
      const m = immoweltMirrorUrls(cfg.search);
      unmapped = m.unmapped;
      if (m.urls.length) tiers.push({ tier: "mirror", entries: m.urls.map((u) => ({ portal, district: u.label, url: u.url, recipe: recipePath(portal) })) });
    }
    const b = built.filter((e) => e.portal === portal);
    if (b.length) tiers.push({ tier: "built", entries: b });
    return { portal, recipe: recipePath(portal), tiers, ...(unmapped?.length ? { unmapped_postcodes: unmapped } : {}), ...(unmappedDistricts.length ? { unmapped_districts: unmappedDistricts } : {}) };
  });
}

if (import.meta.main) {
  const { loadConfig } = await import("./config.ts");
  const args = process.argv.slice(2);
  const text = args.includes("--text");
  const only = args.filter((a) => !a.startsWith("--"));
  const bad = only.filter((p) => !(BROWSER_PORTALS as readonly string[]).includes(p));
  if (bad.length) {
    console.error(`Unknown browser portal: ${bad.join(", ")}. Known: ${BROWSER_PORTALS.join(", ")}`);
    process.exit(1);
  }
  const plan = buildTieredPlan(loadConfig(), only);
  if (text) {
    for (const p of plan) for (const t of p.tiers) {
      if (t.tier === "saved") console.log(`${p.portal} | saved | - | ${t.page} | ${t.open_recipe} then ${p.recipe}`);
      else for (const e of t.entries) console.log(`${p.portal} | ${t.tier} | ${e.district ?? "-"} | ${e.url} | ${e.recipe}`);
    }
  } else process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
}
