import { describe, expect, test } from "bun:test";
import { afterEach } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSearchUrls, computeFieldPresence, hunt, KA_MAX_PAGES, pageUrl, scoreAgainstPrefs, shouldFetchNextPage } from "../hunt.ts";
import { getDb, getRunUrls, resetDbForTests } from "../db.ts";
import { parseGermanDate, parseSearchResults } from "../parse-listing.ts";
import { testConfig } from "./test-config.ts";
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

  test("Kleinanzeigen: Wedding, Treptow, Westend and Friedenau have their own pages", () => {
    expect(buildSearchUrls("kleinanzeigen", { ...prefs, districts: ["Wedding", "Treptow", "Westend", "Friedenau"] })).toEqual([
      "https://www.kleinanzeigen.de/s-wohnung-mieten/wedding/c203l3503",
      "https://www.kleinanzeigen.de/s-wohnung-mieten/treptow/c203l3479",
      "https://www.kleinanzeigen.de/s-wohnung-mieten/westend/c203l25905",
      "https://www.kleinanzeigen.de/s-wohnung-mieten/friedenau/c203l17083",
    ]);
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

  test("municipal companies have one fixed search URL (no composed filter or page URLs)", () => {
    expect(buildSearchUrls("degewo", prefs)).toEqual(["https://www.degewo.de/immosuche"]);
    expect(buildSearchUrls("gesobau", prefs)).toEqual(["https://www.gesobau.de/mieten/wohnungssuche/"]);
    expect(buildSearchUrls("wbm", prefs)).toEqual(["https://www.wbm.de/wohnungen-berlin/angebote/"]);
  });

  test("inberlinwohnen has no HTTP search any more: it moved to the Chrome hunt", () => {
    expect(() => buildSearchUrls("inberlinwohnen", prefs)).toThrow("Chrome hunt (Part C)");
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
    if (url.includes("/seite:")) return ok(url, "<html><body></body></html>");
    if (url.includes("/s-wohnung-mieten/")) return ok(url, SEARCH);
    if (url.includes("3589280874")) return ok(url, DETAIL2);
    return ok(url, DETAIL1);
  };
}

// Wide-open criteria so most fixture cards survive the card-level filter.
const open = (): ReturnType<typeof testConfig> => {
  const cfg = testConfig();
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
    await hunt({ portals: ["kleinanzeigen", "degewo"], jsonMode: true, cfg, fetchPage: async (u) => {
      calls.push(u);
      if (u.includes("kleinanzeigen")) throw new Error("boom");
      return fail(u, "blocked", 403);
    } });
    expect(calls.some((u) => u.includes("degewo"))).toBe(true);
    expect(runs().map((r) => [r.portal, r.status])).toEqual([["kleinanzeigen", "error"], ["degewo", "blocked"]]);
  });

  test("--portal inberlinwohnen reports that it moved to the Chrome hunt, and fetches nothing", async () => {
    useTempDb();
    const calls: string[] = [];
    await hunt({ portals: ["inberlinwohnen"], jsonMode: true, cfg: open(), fetchPage: async (u) => { calls.push(u); return fail(u, "blocked", 403); } });
    expect(calls).toHaveLength(0);
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ portal: "inberlinwohnen", status: "error" });
    expect(String(runs()[0].error)).toContain("Chrome hunt (Part C)");
  });

  test("a hunt over several districts fetches each search page once and dedupes cards across them", async () => {
    useTempDb();
    const cfg = { ...open(), search: { ...open().search, districts: ["Schöneberg", "Kreuzberg", "Charlottenburg"] } };
    const calls: string[] = [];
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: fakeSite(calls) });
    const searches = calls.filter((u) => u.includes("/s-wohnung-mieten/") && !u.includes("/seite:"));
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

describe("Kleinanzeigen paging", () => {
  test("pageUrl puts /seite:N/ before the category segment and leaves page 1 alone", () => {
    const u = "https://www.kleinanzeigen.de/s-wohnung-mieten/pankow/c203l3464";
    expect(pageUrl(u, 1)).toBe(u);
    expect(pageUrl(u, 2)).toBe("https://www.kleinanzeigen.de/s-wohnung-mieten/pankow/seite:2/c203l3464");
    expect(pageUrl(u, 2)).not.toMatch(/preis:|sortierung:|zimmer|qm|\?/);
  });

  test("the stop condition: continue while every card is unseen, stop at the first seen id, at an empty page, and at the cap", () => {
    const cards = [{ external_id: "1" }, { external_id: "2" }];
    const seen = (ids: string[]) => (_p: string, id?: string) => ids.includes(id ?? "");
    expect(shouldFetchNextPage("kleinanzeigen", cards, 1, seen([]))).toBe(true);
    expect(shouldFetchNextPage("kleinanzeigen", cards, 1, seen(["2"]))).toBe(false);
    expect(shouldFetchNextPage("kleinanzeigen", [], 1, seen([]))).toBe(false);
    expect(shouldFetchNextPage("kleinanzeigen", cards, KA_MAX_PAGES - 1, seen([]))).toBe(true);
    expect(shouldFetchNextPage("kleinanzeigen", cards, KA_MAX_PAGES, seen([]))).toBe(false);
  });

  test("promoted seen cards are ignored; a regular seen card or an old posted_at stops paging", () => {
    const seen = (ids: string[]) => (_p: string, id?: string) => ids.includes(id ?? "");
    const since = new Date("2026-12-17T10:00:00Z");
    const promotedSeen = [{ external_id: "p1", promoted: true }, { external_id: "p2", promoted: true }];
    const fresh = [{ external_id: "n1", posted_at: "2026-12-17T20:08:00+01:00" }, { external_id: "n2", posted_at: "2026-12-18" }];
    // page 1: only promoted seen cards plus unseen regular cards keeps paging
    expect(shouldFetchNextPage("kleinanzeigen", [...promotedSeen, ...fresh], 1, seen(["p1", "p2"]), KA_MAX_PAGES, since)).toBe(true);
    // a regular seen card stops
    expect(shouldFetchNextPage("kleinanzeigen", [...promotedSeen, ...fresh], 1, seen(["p1", "p2", "n2"]), KA_MAX_PAGES, since)).toBe(false);
    // a regular unseen card older than the last run stops
    const old = [...fresh, { external_id: "o1", posted_at: "2026-12-15T09:00:00+01:00" }];
    expect(shouldFetchNextPage("kleinanzeigen", old, 1, seen([]), KA_MAX_PAGES, since)).toBe(false);
    // a promoted card with an old date does not stop; no previous run means no date rule
    expect(shouldFetchNextPage("kleinanzeigen", [{ external_id: "p3", promoted: true, posted_at: "2026-11-01" }, ...fresh], 1, seen([]), KA_MAX_PAGES, since)).toBe(true);
    expect(shouldFetchNextPage("kleinanzeigen", old, 1, seen([]), KA_MAX_PAGES, null)).toBe(true);
    // the cap still applies
    expect(shouldFetchNextPage("kleinanzeigen", fresh, KA_MAX_PAGES, seen([]), KA_MAX_PAGES, since)).toBe(false);
  });

  // Distinct ad ids per page so nothing is deduped away; a card page is built from the saved fixture ids.
  const cardPage = (ids: number[]) => "<html><body>" + ids.map((id) =>
    `<article data-adid="${id}"><a href="/s-anzeige/wohnung-${id}/${id}-203-3443"></a><h3><a href="/s-anzeige/wohnung-${id}/${id}-203-3443">Wohnung ${id}</a></h3><span>10827 Schöneberg</span></article>`).join("") + "</body></html>";

  function pagedSite(calls: string[], pages: Record<number, number[]>) {
    return async (url: string): Promise<ScrapeResult> => {
      calls.push(url);
      if (url.includes("/s-anzeige/")) return ok(url, DETAIL1);
      const n = Number(url.match(/seite:(\d+)/)?.[1] ?? 1);
      return ok(url, cardPage(pages[n] ?? []));
    };
  }
  const oneDistrict = () => ({ ...open(), search: { ...open().search, districts: ["Schöneberg"] } });

  test("a fresh database pages to the cap, never past it", async () => {
    useTempDb();
    const calls: string[] = [];
    const pages = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i + 1, [100 + i * 2, 101 + i * 2]]));
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg: oneDistrict(), fetchPage: pagedSite(calls, pages) });
    const searches = calls.filter((u) => u.includes("/s-wohnung-mieten/"));
    expect(searches).toHaveLength(KA_MAX_PAGES);
    expect(searches[KA_MAX_PAGES - 1]).toContain(`/seite:${KA_MAX_PAGES}/`);
    const urls = getRunUrls(runs()[0].id as number);
    expect(urls.map((u) => [u.page, u.cards, u.new, u.already_seen])).toEqual([[1, 2, 2, 0], [2, 2, 2, 0], [3, 2, 2, 0], [4, 2, 2, 0], [5, 2, 2, 0]]);
  });

  test("a second run stops at the first page containing an already-seen ad", async () => {
    useTempDb();
    const cfg = oneDistrict();
    const pages = { 1: [100, 101], 2: [102, 103], 3: [104, 105], 4: [106, 107], 5: [108, 109] };
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: pagedSite([], pages) });
    // New ad 99 on top, then page 2 is page 1 shifted down by one: it contains seen ids.
    const calls: string[] = [];
    await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg, fetchPage: pagedSite(calls, { 1: [99, 100], 2: [101, 102] }) });
    const searches = calls.filter((u) => u.includes("/s-wohnung-mieten/"));
    expect(searches).toHaveLength(1); // page 1 already holds seen id 100
    const urls = getRunUrls(runs()[1].id as number);
    expect(urls).toEqual([{ url: searches[0], page: 1, cards: 2, new: 1, already_seen: 1 }]);
  });
});

describe("funnel logging", () => {
  test("a large page with zero parsed cards is parse_error, not empty", async () => {
    useTempDb();
    const big = "<html><body>" + "<div>markup changed</div>".repeat(10_000) + "</body></html>";
    expect(big.length).toBeGreaterThan(200_000);
    const res = await hunt({ portals: ["kleinanzeigen"], jsonMode: true, cfg: open(), fetchPage: async (u) => ok(u, big) });
    expect(res).toHaveLength(0);
    expect(runs()[0]).toMatchObject({ status: "parse_error", cards_found: 0, http_ok: 1 });
    expect(String(runs()[0].error)).toContain("0 cards");
  });

  test("the run footer counts reject reasons", async () => {
    useTempDb();
    const lines: string[] = [];
    const orig = console.log;
    console.log = (m?: unknown) => { lines.push(String(m)); };
    try { await hunt({ portals: ["kleinanzeigen"], jsonMode: false, cfg: open(), fetchPage: fakeSite([]) }); } finally { console.log = orig; }
    expect(lines.find((l) => l.startsWith("[hunt] kleinanzeigen ok"))).toMatch(/\d+ filtered \(\d+ furnished_temp/);
  });
});

describe("districts without a search page", () => {
  const footersFor = async (districts: string[]) => {
    useTempDb();
    const lines: string[] = [];
    const orig = console.log;
    console.log = (m?: unknown) => { lines.push(String(m)); };
    const cfg = { ...open(), search: { ...open().search, districts } };
    try { await hunt({ portals: ["kleinanzeigen"], jsonMode: false, cfg, fetchPage: fakeSite([]) }); } finally { console.log = orig; }
    return lines.filter((l) => l.includes("WARNING"));
  };
  test("are named in the footer", async () => {
    expect(await footersFor(["Schöneberg", "Atlantis"])).toEqual(["[hunt] kleinanzeigen WARNING: not searched, no known page: Atlantis"]);
  });
  test("no warning when every district is covered, or when the whole city is searched", async () => {
    expect(await footersFor(["Schöneberg", "Wedding"])).toEqual([]);
    expect(await footersFor(["Atlantis"])).toEqual([]);
  });
});

describe("promoted cards on search pages", () => {
  const ad = (id: number, extra: Record<string, unknown>) => [0, { organicAdPreview: [0, { id: [0, id], sortingDate: [0, "Heute, 10:00"], ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, Array.isArray(v) ? [1, v.map((x) => [0, x])] : [0, v]])) }] }];
  const html = "<html><body><astro-island props='" + JSON.stringify({ resultAds: [1, [
    ad(1, { topAd: true, appliedFeatures: ["TOP_AD", "PRIORITY_AD"] }),
    ad(2, { topAd: false, appliedFeatures: ["PRIORITY_AD"] }),
    ad(3, { topAd: false, highlight: true, appliedFeatures: [] }),
    ad(4, { topAd: false, highlight: false, appliedFeatures: [] }),
  ]] }) + "'></astro-island>" + [1, 2, 3, 4].map((id) =>
    `<article><a href="/s-anzeige/w-${id}/${id}-203-3443"></a><h3><a href="/s-anzeige/w-${id}/${id}-203-3443">W ${id}</a></h3></article>`).join("") + "</body></html>";

  test("topAd, highlight and TOP_AD/PRIORITY_AD features mark a card promoted; plain cards are not", () => {
    const cards = parseSearchResults(html, "kleinanzeigen", new Date("2026-12-17T21:00:00Z"));
    expect(cards.map((c) => c.promoted)).toEqual([true, true, true, false]);
  });
});

describe("posted_at on search cards", () => {
  const props = (ads: Array<[number, string]>) => JSON.stringify({ resultAds: [1, ads.map(([id, d]) => [0, { organicAdPreview: [0, { id: [0, id], sortingDate: [0, d] }] }])] });
  const page = (ads: Array<[number, string]>) => `<html><body><astro-island props='${props(ads).replace(/'/g, "&#39;")}'></astro-island>` + ads.map(([id]) =>
    `<article><a href="/s-anzeige/w-${id}/${id}-203-3443"></a><h3><a href="/s-anzeige/w-${id}/${id}-203-3443">W ${id}</a></h3><p>ab dem 01.01.2027 frei</p></article>`).join("") + "</body></html>";
  const now = new Date("2026-12-17T21:00:00Z");

  test("Heute, Gestern and an absolute date become posted_at from the hydration data", () => {
    const cards = parseSearchResults(page([[1, "Heute, 20:08"], [2, "Gestern, 20:08"], [3, "15.12.2026"]]), "kleinanzeigen", now);
    expect(cards.map((c) => c.posted_at)).toEqual(["2026-12-17T20:08:00+01:00", "2026-12-16T20:08:00+01:00", "2026-12-15"]);
  });

  test("a date inside the ad description does not become posted_at", () => {
    const html = page([[1, "Heute, 20:08"]]);
    expect(parseSearchResults(html, "kleinanzeigen", now)[0].posted_at).toBe("2026-12-17T20:08:00+01:00");
  });

  test("the parser still reads the plain-text forms", () => {
    expect(parseGermanDate("Heute, 20:08", now)).toBe("2026-12-17T20:08:00+01:00");
    expect(parseGermanDate("Gestern, 20:08", now)).toBe("2026-12-16T20:08:00+01:00");
    expect(parseGermanDate("15.12.2026", now)).toBe("2026-12-15");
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
