#!/usr/bin/env bun
// browser-plan.ts — what the Chrome hunt visits: one search URL per portal and district, built from
// config/config.toml, plus the fixed extraction recipe to run on each page.
//
// Usage:
//   bun scripts/browser-plan.ts                       # all portals in [portals].browser (JSON)
//   bun scripts/browser-plan.ts immoscout24 immowelt  # only these
//   bun scripts/browser-plan.ts --text                # one "portal | district | url | recipe" line each
//
// Claude never composes these URLs; it navigates to them as printed.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { PluginConfig } from "./types.ts";
import { searchUrls as immoscoutUrls } from "./sources/http-immoscout24.ts";

const __dir = dirname(fileURLToPath(import.meta.url));

export const BROWSER_PORTALS = ["immoscout24", "immowelt", "inberlinwohnen"] as const;
export type BrowserPortal = (typeof BROWSER_PORTALS)[number];

export interface PlanEntry { portal: BrowserPortal; district: string | null; url: string; recipe: string }

// Immowelt path slug per district. Schöneberg was verified live (2026-12-18: it redirects to the
// canonical /suche/mieten/wohnung/berlin-10115/schoneberg-12103/... page); the others follow the
// same pattern and are unverified. Immowelt ignored every price/size/rooms query parameter tried
// (pma, rmi, ami), so the page is unfiltered and ingest applies the configured filters.
const IMMOWELT_SLUGS: Record<string, string> = {
  "Schöneberg": "berlin-schoeneberg",
  "Kreuzberg": "berlin-kreuzberg",
  "Friedrichshain": "berlin-friedrichshain",
  "Prenzlauer Berg": "berlin-prenzlauer-berg",
  "Charlottenburg": "berlin-charlottenburg",
  "Wilmersdorf": "berlin-wilmersdorf",
};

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
        const slug = IMMOWELT_SLUGS[d];
        if (slug) plan.push({ portal, district: d, url: `https://www.immowelt.de/suche/${slug}/wohnungen/mieten`, recipe });
      }
    } else {
      plan.push({ portal, district: null, url: INBERLINWOHNEN_URL, recipe });
    }
  }
  return plan;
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
  const plan = buildPlan(loadConfig(), only);
  if (text) for (const e of plan) console.log(`${e.portal} | ${e.district ?? "-"} | ${e.url} | ${e.recipe}`);
  else process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
}
