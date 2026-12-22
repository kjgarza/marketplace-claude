import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cheerio from "cheerio";
import { hunt, MAX_DETAIL_FETCHES } from "../hunt.ts";
import { getDb, resetDbForTests } from "../db.ts";
import { testConfig } from "./test-config.ts";
import { classifyCategory, detectWbs } from "../extract.ts";
import type { ScrapeResult } from "../types.ts";
import { findNextPageLink, MAX_SEARCH_PAGES, numberDe, resolveWbs } from "../sources/common.ts";
import * as degewo from "../sources/http-degewo.ts";
import * as gesobau from "../sources/http-gesobau.ts";
import * as wbm from "../sources/http-wbm.ts";

const fx = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
const SEARCH = { degewo: fx("degewo-search.html"), gesobau: fx("gesobau-search.html"), wbm: fx("wbm-search.html") };
const DETAIL = { degewo: fx("degewo-detail.html"), gesobau: fx("gesobau-detail.html"), wbm: fx("wbm-detail.html") };
const SEARCH_URLS = { degewo: degewo.SEARCH_URL, gesobau: gesobau.SEARCH_URL, wbm: wbm.SEARCH_URL };

describe("numberDe (German numbers)", () => {
  test("thousands dot, decimal comma, currency and unit noise", () => {
    expect(numberDe("1.234,56 €")).toBe(1234.56);
    expect(numberDe("717,00 EUR")).toBe(717);
    expect(numberDe("1.024,56 €")).toBe(1024.56);
    expect(numberDe("53,33 m²")).toBe(53.33);
    expect(numberDe("ca. 71.7 m²")).toBe(71.7);
    expect(numberDe("1,00")).toBe(1);
    expect(numberDe("2.163,84\n €")).toBe(2163.84);
    expect(numberDe("1.118")).toBe(1118);
    expect(numberDe("sofort")).toBeNull();
    expect(numberDe(null)).toBeNull();
  });
});

describe("parsers on the saved pages (probe of 2026-12-17)", () => {
  test("degewo: 10 cards with url, title, rent, size, rooms and district", () => {
    const cards = degewo.parseCards(SEARCH.degewo);
    expect(cards).toHaveLength(10);
    for (const c of cards) {
      expect(c.url).toMatch(/^https:\/\/www\.degewo\.de\/immosuche\/details\/[^/?#]+$/);
      expect(c.title).toBeTruthy();
      expect(c.external_id).toBeTruthy();
      expect(c.warm_rent).toBeGreaterThan(0);
      expect(c.sqm).toBeGreaterThan(10);
      expect(c.rooms).toBeGreaterThan(0);
      expect(c.district).toBeTruthy();
    }
    expect(cards[0]).toMatchObject({ warm_rent: 1024.56, rooms: 1, sqm: 47.5, district: "Marzahn Mitte", available_from: "sofort" });
    expect(new Set(cards.map((c) => c.external_id)).size).toBe(10);
  });

  test("degewo: the card tag 'Mit WBS' marks the flat as WBS-only, and no other card", () => {
    const wbs = degewo.parseCards(SEARCH.degewo).filter((c) => c.wbs === true);
    expect(wbs.length).toBeGreaterThanOrEqual(2);
    expect(degewo.parseCards(SEARCH.degewo).find((c) => c.title === "1-Zimmer-Wohnung im Eisenhutweg")?.wbs).toBeNull();
  });

  test("gesobau: 6 cards with url, title, warm rent, size, rooms, district and postcode", () => {
    const cards = gesobau.parseCards(SEARCH.gesobau);
    expect(cards).toHaveLength(6);
    for (const c of cards) {
      expect(c.url).toMatch(/^https:\/\/www\.gesobau\.de\/mieten\/wohnungssuche\/detailseite\//);
      expect(c.title).toBeTruthy();
      expect(c.warm_rent).toBeGreaterThan(0);
      expect(c.sqm).toBeGreaterThan(10);
      expect(c.rooms).toBeGreaterThan(0);
      expect(c.district).toBeTruthy();
      expect(c.postcode).toMatch(/^1\d{4}$/);
    }
    expect(cards[0]).toMatchObject({ warm_rent: 894.48, rooms: 1, sqm: 42.67, district: "Hellersdorf", postcode: "12629" });
  });

  test("wbm: 1 card with url, title, warm rent, size, rooms, district and postcode", () => {
    const cards = wbm.parseCards(SEARCH.wbm);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      url: "https://www.wbm.de/wohnungen-berlin/angebote/details/wbs-160-180-220-perfekt-fuer-kleine-familien-3-zimmer-wohnung-mit-balkon/",
      warm_rent: 999.5, sqm: 71.7, rooms: 3, district: "Spandau", postcode: "13591",
    });
    expect(cards[0].title).toContain("WBS 160/180/220");
  });

  test("detail pages add cold and warm rent, size, rooms, postcode, availability and the listing's own text", () => {
    expect(degewo.parseDetail(DETAIL.degewo, "https://www.degewo.de/immosuche/details/x")).toMatchObject({
      title: "1-Zimmer-Wohnung im Eisenhutweg", cold_rent: 842.62, warm_rent: 995.87, sqm: 53.33, rooms: 1, postcode: "12487", available_from: "sofort",
    });
    expect(gesobau.parseDetail(DETAIL.gesobau, "https://www.gesobau.de/mieten/wohnungssuche/detailseite/x/")).toMatchObject({
      title: "Modernes Single-Apartment zum Wohlfühlen", cold_rent: 721.28, warm_rent: 897.08, sqm: 45.08, rooms: 1, postcode: "12629", district: "Hellersdorf", available_from: "01.03.2027",
    });
    expect(wbm.parseDetail(DETAIL.wbm, "https://www.wbm.de/wohnungen-berlin/angebote/details/x/")).toMatchObject({
      cold_rent: 717, warm_rent: 999.5, sqm: 71.7, rooms: 3, postcode: "13591", available_from: "sofort",
    });
  });

  test("pagination: the next page link is taken from the page, not composed", () => {
    const d = findNextPageLink(cheerio.load(SEARCH.degewo), degewo.SEARCH_URL, 1);
    expect(d).toMatch(/^https:\/\/www\.degewo\.de\/immosuche\?tx_openimmo_immobilie%5Bpage%5D=2&tx_openimmo_immobilie%5Bsearch%5D=paginate&cHash=[0-9a-f]{32}$/);
    const g = findNextPageLink(cheerio.load(SEARCH.gesobau), gesobau.SEARCH_URL, 1);
    expect(g).toBe("https://www.gesobau.de/mieten/wohnungssuche/?tx_solr%5Bpage%5D=2");
    expect(findNextPageLink(cheerio.load(SEARCH.degewo), degewo.SEARCH_URL, 40)).toBeNull();
    expect(findNextPageLink(cheerio.load(SEARCH.wbm), wbm.SEARCH_URL, 1)).toBeNull();
  });

  test("a cap of 12 pages covers the 11 degewo pages of 2026-12-17", () => {
    expect(MAX_SEARCH_PAGES).toBe(12);
  });
});

describe("WBS rule", () => {
  test("a structured 'Ja' is required; a WBS title is required even when the structured field says Nein", () => {
    expect(resolveWbs(true, "Helle Wohnung", null)).toBe(true);
    expect(resolveWbs(false, "WBS 160/180/220 - Perfekt für kleine Familien", "…")).toBe(true);
    expect(wbm.parseDetail(DETAIL.wbm, "https://www.wbm.de/wohnungen-berlin/angebote/details/x/").wbs).toBe(true);
  });

  test("without a structured field the description decides; 'Nein' ignores a description that only explains WBS rules", () => {
    expect(resolveWbs(null, "Helle Wohnung", "Für die Anmietung ist ein gültiger WBS notwendig.")).toBe(true);
    expect(resolveWbs(null, "Helle Wohnung", "Ohne WBS, sofort frei.")).toBe(false);
    expect(resolveWbs(false, "Helle Wohnung", "Personen mit einem WBS können nicht berücksichtigt werden (WBS-Grenze).")).toBe(false);
  });

  test("a non-WBS degewo detail is not WBS: the navigation's 'WBS-Schnellcheck' stays out of the description", () => {
    expect(DETAIL.degewo).toContain("WBS-Schnellcheck"); // the chrome really carries it
    const d = degewo.parseDetail(DETAIL.degewo, "https://www.degewo.de/immosuche/details/1-zimmer-wohnung-im-eisenhutweg");
    expect(d.description).toBeTruthy();
    expect(d.description).not.toMatch(/wbs|schnellcheck/i);
    expect(detectWbs(d.title, d.description)).toBe(false);
    expect(d.wbs).toBe(false);
  });

  test("a non-WBS GESOBAU detail is not WBS, although its text explains the WBS rules", () => {
    expect(DETAIL.gesobau).toContain("Mieten mit WBS");
    expect(DETAIL.gesobau).toContain("WBS-Schnell-Check");
    const d = gesobau.parseDetail(DETAIL.gesobau, "https://www.gesobau.de/mieten/wohnungssuche/detailseite/x/");
    expect(d.description).not.toMatch(/schnell-?check|mieten mit wbs/i);
    expect(d.description).toMatch(/Wohnberechtigungsschein/); // the listing's own paragraph: kept, but the field says "WBS: nein"
    expect(d.wbs).toBe(false);
  });
});

// ---- end-to-end hunts over the saved pages, with an injected fetch (no network, no sleeping) ----

let tempDir: string | undefined;
function useTempDb() {
  resetDbForTests();
  tempDir = mkdtempSync(join(tmpdir(), "berlin-flats-municipal-"));
  getDb(join(tempDir, "state.db"));
}
afterEach(() => {
  resetDbForTests();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

const ok = (url: string, html: string): ScrapeResult => ({ html, tier: 1, url, state: "ok", status: 200, ms: 1 });
const wall = (url: string, status = 403): ScrapeResult => ({ html: "", tier: 0, url, state: "blocked", status, ms: 1, error: `blocked (HTTP ${status})` });

type Source = "degewo" | "gesobau" | "wbm";
const sourceOf = (url: string): Source => (url.includes("degewo") ? "degewo" : url.includes("gesobau") ? "gesobau" : "wbm");
const isDetail = (url: string) => /\/details\/|\/detailseite\//.test(url);

/** Search pages (any page number) and details come from the saved fixtures. */
function fakeSites(calls: string[]) {
  return async (url: string): Promise<ScrapeResult> => {
    calls.push(url);
    const s = sourceOf(url);
    return ok(url, isDetail(url) ? DETAIL[s] : SEARCH[s]);
  };
}

// Wide-open criteria so the card-level filter keeps the fixture flats; WBS stays off.
const open = (wbs = false): ReturnType<typeof testConfig> => {
  const cfg = testConfig();
  return {
    ...cfg,
    profile: { ...cfg.profile, wbs },
    search: { ...cfg.search, districts: [], postcodes: undefined, min_sqm: 20, min_rooms: 1, max_rooms: 6, max_warm_rent_eur: 5000, max_cold_rent_eur: 5000, deal_breakers: [] },
  };
};
const rows = (portal: string) => getDb().query("SELECT * FROM listings WHERE portal=$p").all({ $p: portal } as never) as Array<Record<string, unknown>>;
const runs = () => getDb().query("SELECT * FROM runs ORDER BY id").all() as Array<Record<string, unknown>>;

async function huntWithFooters(portals: string[], fetchPage: (u: string) => Promise<ScrapeResult>, cfg = open()) {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try {
    const res = await hunt({ portals, jsonMode: false, cfg, fetchPage });
    return { res, footers: lines.filter((l) => l.startsWith("[hunt] ") && !l.startsWith("[hunt] URL") && !l.startsWith("[hunt] Searching")) };
  } finally {
    console.log = orig;
  }
}

describe("hunt (municipal sources, saved pages)", () => {
  test("each source reports ok with its cards, and stores listings with rent and size", async () => {
    useTempDb();
    const calls: string[] = [];
    const { footers } = await huntWithFooters(["degewo", "gesobau", "wbm"], fakeSites(calls));
    expect(footers.some((f) => /^\[hunt\] degewo ok 10 cards, \d+ new/.test(f))).toBe(true);
    expect(footers.some((f) => /^\[hunt\] gesobau ok 6 cards, \d+ new/.test(f))).toBe(true);
    expect(footers.some((f) => /^\[hunt\] wbm ok 1 cards, \d+ new/.test(f))).toBe(true);
    for (const portal of ["degewo", "gesobau", "wbm"]) {
      const withFacts = rows(portal).filter((r) => (r.cold_rent != null || r.warm_rent != null) && r.sqm != null);
      expect(withFacts.length).toBeGreaterThan(0);
    }
    expect(runs().map((r) => [r.portal, r.status])).toEqual([["degewo", "ok"], ["gesobau", "ok"], ["wbm", "ok"]]);
  });

  test("search pages after the first are links taken from the page, at most 12 per source", async () => {
    useTempDb();
    const calls: string[] = [];
    await hunt({ portals: ["degewo"], jsonMode: true, cfg: open(), fetchPage: fakeSites(calls) });
    const searches = calls.filter((u) => !isDetail(u));
    expect(searches[0]).toBe(degewo.SEARCH_URL);
    expect(searches.length).toBeGreaterThan(1);
    expect(searches.length).toBeLessThanOrEqual(MAX_SEARCH_PAGES);
    const $ = cheerio.load(SEARCH.degewo);
    const links = [...$("a[href]").map((_, a) => $(a).attr("href") ?? "").get(), ...$("option[value]").map((_, o) => $(o).attr("value") ?? "").get()];
    const offered = new Set(links.map((h) => new URL(h, degewo.SEARCH_URL).toString().split("#")[0]));
    for (const u of searches.slice(1)) expect(offered.has(u)).toBe(true);
    // The second request restarts the search in the page's own warm-rent order.
    expect(searches[1]).toBe(degewo.warmRentSortUrl(SEARCH.degewo, degewo.SEARCH_URL) ?? "missing sort link");
    expect(searches[1]).toContain("immobilie_preise_warmmiete");
  });

  test("a search that sees fewer listings than the site states says so in the footer", async () => {
    useTempDb();
    // The fixture says "104 Ergebnisse"; every fake page repeats the same 10 cards.
    const { footers } = await huntWithFooters(["degewo"], fakeSites([]));
    expect(degewo.statedTotal(SEARCH.degewo)).toBe(104);
    expect(footers.find((f) => f.includes("degewo ok 10 cards"))).toContain("saw 10 of 104 listings the site reports");
  });

  test("a second hunt over the same pages yields 0 new", async () => {
    useTempDb();
    const cfg = open();
    const first = await hunt({ portals: ["degewo", "gesobau", "wbm"], jsonMode: true, cfg, fetchPage: fakeSites([]) });
    expect(first.length).toBeGreaterThan(0);
    const second = await hunt({ portals: ["degewo", "gesobau", "wbm"], jsonMode: true, cfg, fetchPage: fakeSites([]) });
    expect(second).toHaveLength(0);
  });

  test("detail fetches stay within the budget per source; the rest are stored from card data as incomplete", async () => {
    useTempDb();
    const calls: string[] = [];
    // Later search pages list 10 more distinct flats (same markup, renamed slugs): 20 cards in all.
    const site = fakeSites(calls);
    const fetchPage = async (u: string) => {
      const res = await site(u);
      if (!isDetail(u) && u !== degewo.SEARCH_URL) return { ...res, html: res.html.replaceAll("/immosuche/details/", "/immosuche/details/p2-") };
      return res;
    };
    await hunt({ portals: ["degewo"], jsonMode: true, cfg: open(true), fetchPage });
    expect(calls.filter(isDetail).length).toBe(MAX_DETAIL_FETCHES);
    expect(rows("degewo").length).toBeGreaterThan(MAX_DETAIL_FETCHES);
    const waiting = rows("degewo").filter((r) => r.detail_fetched_at === null && r.verdict === "pending");
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((r) => r.completeness === "incomplete")).toBe(true);
  });

  test("WBM's WBS title is filtered as wbs_required without a detail fetch, while profile.wbs = false", async () => {
    useTempDb();
    const calls: string[] = [];
    await hunt({ portals: ["wbm"], jsonMode: true, cfg: open(false), fetchPage: fakeSites(calls) });
    expect(calls.filter(isDetail)).toHaveLength(0);
    expect(rows("wbm")).toHaveLength(1);
    expect(rows("wbm")[0]).toMatchObject({ verdict: "filtered", reject_reason: "wbs_required" });
  });

  test("with profile.wbs = true the same WBM flat is kept and its detail page is read", async () => {
    useTempDb();
    const calls: string[] = [];
    await hunt({ portals: ["wbm"], jsonMode: true, cfg: open(true), fetchPage: fakeSites(calls) });
    expect(calls.filter(isDetail)).toHaveLength(1);
    expect(rows("wbm")[0]).toMatchObject({ verdict: "pending", cold_rent: 717, warm_rent: 999.5, sqm: 71.7, rooms: 3, postcode: "13591" });
  });

  test("degewo cards tagged 'Mit WBS' are filtered; a flat without the tag is not, and the nav text does not leak", async () => {
    useTempDb();
    await hunt({ portals: ["degewo"], jsonMode: true, cfg: open(), fetchPage: fakeSites([]) });
    const all = rows("degewo");
    const filtered = all.filter((r) => r.reject_reason === "wbs_required");
    expect(filtered.length).toBeGreaterThanOrEqual(2);
    expect(all.length - filtered.length).toBeGreaterThan(0);
    expect(all.some((r) => r.verdict === "pending")).toBe(true);
  });

  test("GESOBAU flats read from detail pages that mention WBS rules are not filtered as wbs_required", async () => {
    useTempDb();
    await hunt({ portals: ["gesobau"], jsonMode: true, cfg: open(), fetchPage: fakeSites([]) });
    expect(rows("gesobau").length).toBe(6);
    expect(rows("gesobau").some((r) => r.reject_reason === "wbs_required")).toBe(false);
    expect(rows("gesobau").some((r) => r.verdict === "pending" && r.detail_fetched_at !== null)).toBe(true);
  });

  test("municipal rows get no price-outlier scam reason, whatever their rent per m²", async () => {
    useTempDb();
    await hunt({ portals: ["degewo", "gesobau", "wbm"], jsonMode: true, cfg: open(true), fetchPage: fakeSites([]) });
    for (const portal of ["degewo", "gesobau", "wbm"]) {
      expect(rows(portal).every((r) => r.verdict !== "block" && r.verdict !== "review")).toBe(true);
    }
  });

  test("a forced 403 gives status blocked, stores nothing, and shows up in the footer", async () => {
    useTempDb();
    const calls: string[] = [];
    const { res, footers } = await huntWithFooters(["degewo", "gesobau", "wbm"], async (u) => { calls.push(u); return wall(u, 403); });
    expect(res).toHaveLength(0);
    for (const portal of ["degewo", "gesobau", "wbm"]) {
      expect(rows(portal)).toHaveLength(0);
      expect(footers.some((f) => f.includes(`${portal} blocked`))).toBe(true);
    }
    expect(runs().map((r) => [r.portal, r.status, r.http_status, r.cards_found])).toEqual([
      ["degewo", "blocked", 403, 0], ["gesobau", "blocked", 403, 0], ["wbm", "blocked", 403, 0],
    ]);
    expect(calls).toHaveLength(3); // one request per source: a block is a result, no retry
  });

  test("a wall on the second search page keeps the first page's cards and says so in the footer", async () => {
    useTempDb();
    const { footers } = await huntWithFooters(["degewo"], async (u) => {
      if (isDetail(u)) return ok(u, DETAIL.degewo);
      return u === degewo.SEARCH_URL ? ok(u, SEARCH.degewo) : wall(u, 429);
    });
    expect(rows("degewo")).toHaveLength(10);
    expect(footers.find((f) => f.includes("degewo ok 10 cards"))).toContain("search stopped after 1 pages");
  });
});

describe("student-only housing", () => {
  test("GESOBAU cards tagged Für Studierende are classified student; others stay flats", () => {
    const cards = gesobau.parseCards(SEARCH.gesobau);
    const students = cards.filter((c) => classifyCategory(c.title, c.description) === "student");
    expect(students.length).toBeGreaterThan(0);
    for (const c of cards.filter((c) => !students.includes(c))) expect(c.description ?? null).toBeNull();
  });
});

describe("senior-only housing", () => {
  test("the saved degewo and GESOBAU pages' age-restricted listings are classified senior, and nothing else is", () => {
    const senior = (cards: Array<{ title?: string | null; description?: string | null }>) =>
      cards.filter((c) => classifyCategory(c.title, c.description) === "senior").map((c) => c.title);
    expect(senior(degewo.parseCards(SEARCH.degewo))).toHaveLength(3);
    expect(senior(gesobau.parseCards(SEARCH.gesobau))).toEqual(["Zurücklehnen & genießen für Menschen ab 65 Jahren"]);
    expect(senior(wbm.parseCards(SEARCH.wbm))).toHaveLength(0);
  });
});
