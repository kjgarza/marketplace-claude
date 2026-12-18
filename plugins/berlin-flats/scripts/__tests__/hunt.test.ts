import { describe, expect, test } from "bun:test";
import { afterEach } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSearchUrls, computeFieldPresence, hunt, scoreAgainstPrefs } from "../hunt.ts";
import { getDb, resetDbForTests } from "../db.ts";
import { loadConfig } from "../config.ts";
import type { ScrapeResult } from "../types.ts";

const prefs = {
  max_warm_rent_eur: 2200,
  max_cold_rent_eur: 2000,
  min_rooms: 2,
  max_rooms: 4,
  min_sqm: 100,
  districts: ["Schöneberg"],
  keywords_required: ["Altbau"],
  deal_breakers: ["WG", "Tausch"],
};

describe("buildSearchUrls", () => {
  const six = { ...prefs, districts: ["Schöneberg", "Kreuzberg", "Prenzlauer Berg", "Friedrichshain", "Charlottenburg", "Wilmersdorf"] };

  test("Kleinanzeigen: one search URL per configured district, not only the first", () => {
    const urls = buildSearchUrls("kleinanzeigen", six);
    expect(urls).toContain("https://www.kleinanzeigen.de/s-wohnung-mieten/schoeneberg/c203l3443");
    expect(urls).toContain("https://www.kleinanzeigen.de/s-wohnung-mieten/charlottenburg/c203l3332");
    expect(urls).toContain("https://www.kleinanzeigen.de/s-wohnung-mieten/wilmersdorf/c203l3532");
    expect(urls).toContain("https://www.kleinanzeigen.de/s-wohnung-mieten/pankow/c203l3464");
    // Kreuzberg and Friedrichshain share one Bezirk page: fetched once.
    expect(urls.filter((u) => u.includes("friedrichshain-kreuzberg"))).toHaveLength(1);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toHaveLength(5);
  });

  test("Kleinanzeigen URLs are page 1 in the default (newest-first) order and inside robots.txt", () => {
    for (const u of buildSearchUrls("kleinanzeigen", six)) {
      expect(u).not.toMatch(/sortierung:|preis:|s-feed\.rss|\?/);
      expect(u).toMatch(/\/c203l\d+$/);
    }
  });

  test("an unconfigured or unknown district falls back to the whole city", () => {
    expect(buildSearchUrls("kleinanzeigen", { ...prefs, districts: [] })).toEqual(["https://www.kleinanzeigen.de/s-wohnung-mieten/berlin/c203l3331"]);
    expect(buildSearchUrls("kleinanzeigen", { ...prefs, districts: ["Atlantis"] })).toEqual(["https://www.kleinanzeigen.de/s-wohnung-mieten/berlin/c203l3331"]);
  });

  test("ImmoScout24 builds a URL per district too", () => {
    const urls = buildSearchUrls("immoscout24", six);
    expect(urls).toHaveLength(6);
    expect(urls.some((u) => u.includes("berlin/berlin/tempelhof-schoeneberg/schoeneberg/"))).toBe(true);
    expect(urls.some((u) => u.includes("berlin/berlin/charlottenburg-wilmersdorf/wilmersdorf/"))).toBe(true);
    expect(urls[0]).toContain("price=-2200.0&pricetype=calculatedtotalrent");
  });

  test("rejects unknown portals", () => {
    expect(() => buildSearchUrls("unknown", prefs)).toThrow("Unknown portal");
  });

  test("builds the inberlinwohnen search URL (fixed — no server-side filter params)", () => {
    expect(buildSearchUrls("inberlinwohnen", prefs)).toEqual(["https://www.inberlinwohnen.de/wohnungsfinder/"]);
  });
});

describe("scoreAgainstPrefs", () => {
  test("accepts matching listings", () => {
    expect(scoreAgainstPrefs(
      { portal: "x", url: "https://example.test", title: "Schöne Altbauwohnung", description: "Altbau mit Balkon", cold_rent: 1800, warm_rent: 2100, rooms: 3, sqm: 110, district: "Schöneberg" },
      prefs,
    )).toBe(100);
  });

  test("rejects budget, deal breaker, keyword, district, and size mismatches", () => {
    expect(scoreAgainstPrefs({ portal: "x", url: "https://example.test", warm_rent: 3000, rooms: 3, sqm: 110, district: "Schöneberg", title: "Altbau" }, prefs)).toBe(-1);
    expect(scoreAgainstPrefs({ portal: "x", url: "https://example.test", title: "WG Zimmer Altbau", cold_rent: 1000, rooms: 3, sqm: 110, district: "Schöneberg" }, prefs)).toBe(-1);
    expect(scoreAgainstPrefs({ portal: "x", url: "https://example.test", title: "Neubau Wohnung", description: "Neubau mit Balkon", cold_rent: 1000, rooms: 3, sqm: 110, district: "Schöneberg" }, prefs)).toBe(-1);
    expect(scoreAgainstPrefs({ portal: "x", url: "https://example.test", title: "Altbau", cold_rent: 1000, rooms: 3, sqm: 110, district: "Wedding" }, prefs)).toBe(-1);
    expect(scoreAgainstPrefs({ portal: "x", url: "https://example.test", title: "Altbau", cold_rent: 1000, rooms: 3, sqm: 60, district: "Schöneberg" }, prefs)).toBe(-1);
  });
});

describe("scoreAgainstPrefs — keywords_required without description", () => {
  const base = { portal: "inberlinwohnen", url: "https://example.test", title: "Wohnung in Schöneberg", cold_rent: 1000, rooms: 3, sqm: 110, district: "Schöneberg" };

  test("does not hard-fail keywords_required when the listing has no description", () => {
    expect(scoreAgainstPrefs(base, prefs)).toBe(100);
    expect(scoreAgainstPrefs({ ...base, description: "  " }, prefs)).toBe(100);
  });

  test("still enforces keywords_required when a description exists", () => {
    expect(scoreAgainstPrefs({ ...base, description: "Neubau, 3. OG" }, prefs)).toBe(-1);
  });

  test("still applies deal breakers without a description", () => {
    expect(scoreAgainstPrefs({ ...base, title: "WG Zimmer" }, prefs)).toBe(-1);
  });
});

describe("computeFieldPresence", () => {
  test("returns the fraction of listings with each tracked field present", () => {
    const presence = computeFieldPresence([
      { portal: "x", url: "https://example.test/1", title: "A", cold_rent: 1000, sqm: 50, district: "Mitte" },
      { portal: "x", url: "https://example.test/2", title: "B", cold_rent: null, sqm: 60, district: "Mitte" },
    ]);
    expect(presence.title).toBe(1);
    expect(presence.cold_rent).toBe(0.5);
    expect(presence.sqm).toBe(1);
    expect(presence.rooms).toBe(0);
  });

  test("returns an empty object for zero listings", () => {
    expect(computeFieldPresence([])).toEqual({});
  });
});

// ---- end-to-end hunt over saved pages, with an injected fetch (no network, no sleeping) ----

const fx = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
const SEARCH = fx("kleinanzeigen-search.html");
const DETAIL1 = fx("kleinanzeigen-detail-1.html");
const DETAIL2 = fx("kleinanzeigen-detail-2.html");

let tempDir: string | undefined;
function useTempDb() {
  resetDbForTests();
  tempDir = mkdtempSync(join(tmpdir(), "berlin-flats-hunt-"));
  getDb(join(tempDir, "state.db"));
}
afterEach(() => {
  resetDbForTests();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

const ok = (url: string, html: string): ScrapeResult => ({ html, tier: 1, url, state: "ok", status: 200, ms: 1 });
const fail = (url: string, state: "blocked" | "error", status: number | null): ScrapeResult => ({ html: "", tier: 0, url, state, status, ms: 1, error: state });

// Real search page and details; any other detail URL gets flat 1's page.
function fakeSite(calls: string[], overrides: Record<string, ScrapeResult> = {}) {
  return async (url: string): Promise<ScrapeResult> => {
    calls.push(url);
    if (overrides[url]) return overrides[url];
    if (url.includes("/s-wohnung-mieten/")) return ok(url, SEARCH);
    if (url.includes("3589280874")) return ok(url, DETAIL2);
    return ok(url, DETAIL1);
  };
}

// Wide-open criteria so most fixture cards survive the card-level filter.
const open = (): ReturnType<typeof loadConfig> => {
  const cfg = loadConfig();
  return { ...cfg, search: { ...cfg.search, districts: [], postcodes: undefined, min_sqm: 20, min_rooms: 1, max_rooms: 6, max_warm_rent_eur: 5000, max_cold_rent_eur: 5000, deal_breakers: [] } };
};
const rows = () => getDb().query("SELECT * FROM listings").all() as Array<Record<string, unknown>>;
const runs = () => getDb().query("SELECT * FROM runs ORDER BY id").all() as Array<Record<string, unknown>>;
const detailCalls = (calls: string[]) => calls.filter((u) => u.includes("/s-anzeige/"));

describe("hunt (Kleinanzeigen, saved pages)", () => {
  test("a second hunt over the same pages yields 0 new", async () => {
    useTempDb();
    const cfg = open();
    const first = await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite([]) });
    expect(first.length).toBeGreaterThan(0);
    const second = await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite([]) });
    expect(second).toHaveLength(0);
  });

  test("fetches at most 10 detail pages per run; the rest are stored from card data as incomplete", async () => {
    useTempDb();
    const cfg = open();
    const calls: string[] = [];
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite(calls) });
    expect(detailCalls(calls).length).toBe(10);
    const waiting = rows().filter((r) => r.verdict === "pending" && r.detail_fetched_at === null);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((r) => r.completeness === "incomplete")).toBe(true);
  });

  test("the next run completes waiting listings (still capped at 10) without reporting them as new", async () => {
    useTempDb();
    const cfg = open();
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite([]) });
    const before = rows().filter((r) => r.detail_fetched_at === null && r.verdict === "pending").length;
    const calls: string[] = [];
    const second = await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite(calls) });
    expect(second).toHaveLength(0);
    expect(detailCalls(calls).length).toBe(Math.min(10, before));
    const after = rows().filter((r) => r.detail_fetched_at === null && r.verdict === "pending").length;
    expect(after).toBe(before - Math.min(10, before));
  });

  test("cards the card data already rejects cost no detail fetch", async () => {
    useTempDb();
    const cfg = { ...open(), search: { ...open().search, min_sqm: 5000 } };
    const calls: string[] = [];
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite(calls) });
    expect(detailCalls(calls)).toHaveLength(0);
    expect(rows().length).toBeGreaterThan(20);
    expect(rows().every((r) => r.verdict === "filtered")).toBe(true);
  });

  test("no swap, wanted, furnished or temporary ad is reported as a match or near miss", async () => {
    useTempDb();
    const reported = await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg: open(), fetchPage: fakeSite([]) });
    expect(reported.length).toBeGreaterThan(0);
    expect(reported.every((l) => l.category === "flat")).toBe(true);
    const junk = rows().filter((r) => /möbliert|tausch|zwischenmiete|untermiete|befristet/i.test(String(r.title)));
    expect(junk.length).toBeGreaterThan(0);
    expect(junk.every((r) => r.verdict === "filtered")).toBe(true);
  });

  test("a captcha page creates no rows, and the run is recorded as blocked", async () => {
    useTempDb();
    const calls: string[] = [];
    const wall = (url: string) => fail(url, "blocked", 200);
    const res = await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg: open(), fetchPage: async (u) => { calls.push(u); return wall(u); } });
    expect(res).toHaveLength(0);
    expect(rows()).toHaveLength(0);
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ portal: "kleinanzeigen", status: "blocked", http_ok: 0, cards_found: 0 });
    expect(calls).toHaveLength(1); // no second route, no detail fetches
  });

  test("a 200 with no cards is empty, not blocked and not an error", async () => {
    useTempDb();
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg: open(), fetchPage: async (u) => ok(u, "<html><body>" + "nichts ".repeat(100) + "</body></html>") });
    expect(runs()[0]).toMatchObject({ status: "empty", cards_found: 0, http_ok: 1 });
  });

  test("a failed detail fetch leaves the listing unseen, and the next run retries it", async () => {
    useTempDb();
    const cfg = open();
    const target = "https://www.kleinanzeigen.de/s-anzeige/2-zim-wohnung-in-berlin-mitte/3601821914-203-9668";
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite([], { [target]: fail(target, "error", 500) }) });
    expect(rows().find((r) => r.external_id === "3601821914")).toBeUndefined();
    expect(rows().length).toBeGreaterThan(1);
    const again = await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite([]) });
    expect(again.map((l) => l.external_id)).toContain("3601821914");
  });

  test("a verdict set by the user survives a re-hunt", async () => {
    useTempDb();
    const cfg = open();
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite([]) });
    const id = rows().find((r) => r.verdict === "pending" && r.detail_fetched_at !== null)!.id as number;
    const { setVerdict } = await import("../db.ts");
    setVerdict(id, "rejected", "too dark");
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite([]) });
    const row = getDb().query("SELECT verdict, reject_reason FROM listings WHERE id=$id").get({ $id: id } as never);
    expect(row).toEqual({ verdict: "rejected", reject_reason: "too dark" });
  });

  test("one portal failing does not stop the next", async () => {
    useTempDb();
    const cfg = open();
    const calls: string[] = [];
    await hunt({ portals: ["kleinanzeigen", "inberlinwohnen"], jsonMode: true, cfg, fetchPage: async (u) => {
      calls.push(u);
      if (u.includes("kleinanzeigen")) throw new Error("boom");
      return fail(u, "blocked", 403);
    } });
    expect(calls.some((u) => u.includes("inberlinwohnen"))).toBe(true);
    expect(runs().map((r) => [r.portal, r.status])).toEqual([["kleinanzeigen", "error"], ["inberlinwohnen", "blocked"]]);
  });

  test("a hunt over several districts fetches each search page once and dedupes cards across them", async () => {
    useTempDb();
    const cfg = { ...open(), search: { ...open().search, districts: ["Schöneberg", "Kreuzberg", "Charlottenburg"] } };
    const calls: string[] = [];
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite(calls) });
    const searches = calls.filter((u) => u.includes("/s-wohnung-mieten/"));
    expect(searches).toHaveLength(3);
    expect(new Set(searches).size).toBe(3);
    const ids = rows().map((r) => r.external_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("at least 85% of stored flats carry size and rooms", async () => {
    useTempDb();
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg: open(), fetchPage: fakeSite([]) });
    const flats = rows().filter((r) => r.category === "flat");
    expect(flats.length).toBeGreaterThan(0);
    expect(flats.filter((r) => r.sqm != null && r.rooms != null).length / flats.length).toBeGreaterThanOrEqual(0.85);
  });
});

describe("hunt (ImmoScout24 spillover)", () => {
  test("spillover cards outside the configured districts are dropped; an ID seen on two district pages is stored once", async () => {
    useTempDb();
    const base = open();
    const cfg = { ...base, search: { ...base.search, districts: ["Schöneberg", "Kreuzberg"] } };
    const page = fx("immoscout-search-cards.html");
    const calls: string[] = [];
    const fetchPage = async (url: string): Promise<ScrapeResult> => {
      calls.push(url);
      return url.includes("/Suche/de/") ? ok(url, page) : fail(url, "error", 500);
    };
    await hunt({ portals: ["immoscout24"], jsonMode: true, cfg, fetchPage });
    const detail = (id: string) => calls.filter((u) => u.endsWith(`/expose/${id}`)).length;
    expect(calls.filter((u) => u.includes("/Suche/de/"))).toHaveLength(2);
    expect(detail("100000006")).toBe(0);  // Gesundbrunnen spillover: dropped before any detail fetch
    expect(detail("100000005")).toBe(1);  // on both pages (and as spillover), fetched once
    const ids = rows().map((r) => String(r.external_id));
    expect(ids).toContain("100000007");   // Kreuzberg spillover: district is configured, the category rule filters it
    expect(rows().find((r) => r.external_id === "100000007")?.reject_reason).toBe("furnished_temp");
  });
});
