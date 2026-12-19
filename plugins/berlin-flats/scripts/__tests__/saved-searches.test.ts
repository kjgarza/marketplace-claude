import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getDb, resetDbForTests } from "../db.ts";
import { ingestListings } from "../ingest.ts";
import { loadConfig } from "../config.ts";
import { buildPlan } from "../browser-plan.ts";
import {
  applyImport, loadSavedSearches, normalizeSavedSearchUrl, saveSavedSearches, validateEntries,
  type SavedSearchStore,
} from "../saved-searches.ts";
import type { PluginConfig, RawListing } from "../types.ts";

const cfg = loadConfig();
let tempDir: string | undefined;
const temp = () => (tempDir = mkdtempSync(join(tmpdir(), "berlin-flats-saved-")));
afterEach(() => {
  resetDbForTests();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

// Shape of the URLs on Immowelt's saved-search page (2026-12-19): repeated order, an m= click tag.
const IW = "https://www.immowelt.de/classified-search?certificateOfEligibilityNeeded=No&distributionTypes=Rent&estateTypes=Apartment"
  + "&locations=POCODE1,POCODE2&numberOfRoomsMin=3&priceMax=2300&priceType=Default&projectTypes=Stock&spaceMin=81"
  + "&order=DateDesc&order=DateDesc&m=saved_search_card-slider-see_more-search_results";
// ImmoScout24's saved drawn search, as its results button opens it (shape value shortened).
const IS = "https://www.immobilienscout24.de/Suche/shape/wohnung-mieten?shape=Z2V5Y2JA&numberofrooms=3.0-&price=-2300.0"
  + "&livingspace=81.0-&pricetype=rentpermonth&saveSearchId=203540824&enteredFrom=saved_search";

describe("saved-search URL validation", () => {
  test("Immowelt: keeps the filters, drops the click tag and the repeated order", () => {
    const n = normalizeSavedSearchUrl("immowelt", IW);
    expect("url" in n).toBe(true);
    const u = new URL((n as { url: string }).url);
    expect(u.searchParams.getAll("order")).toEqual(["DateDesc"]);
    expect(u.searchParams.has("m")).toBe(false);
    expect(u.searchParams.get("locations")).toBe("POCODE1,POCODE2");
    expect(u.searchParams.get("projectTypes")).toBe("Stock");
  });

  test("ImmoScout24: keeps shape and filters, drops enteredFrom", () => {
    const u = new URL((normalizeSavedSearchUrl("immoscout24", IS) as { url: string }).url);
    expect(u.pathname).toBe("/Suche/shape/wohnung-mieten");
    expect(u.searchParams.get("shape")).toBe("Z2V5Y2JA");
    expect(u.searchParams.has("enteredFrom")).toBe(false);
    expect(u.searchParams.get("saveSearchId")).toBe("203540824");
  });

  test("rejects other hosts, look-alikes, non-search paths, http and missing locations/shape", () => {
    const bad: [Parameters<typeof normalizeSavedSearchUrl>[0], string][] = [
      ["immowelt", IW.replace("www.immowelt.de", "www.immowelt.de.evil.com")],
      ["immowelt", IW.replace("https:", "http:")],
      ["immowelt", "https://www.immowelt.de/expose/8ab31dbb-6db8-49cb-9a30-a48f22ad4b6f"],
      ["immowelt", "https://www.immowelt.de/nutzerportal/gespeicherte-suchen"],
      ["immowelt", "https://www.immowelt.de/classified-search?priceMax=2300"],
      ["immowelt", "https://click.by.immowelt.de/?qs=abc"],
      ["immoscout24", IW],
      ["immoscout24", "https://www.immobilienscout24.de/savedsearch/myscout/manage"],
      ["immoscout24", "https://www.immobilienscout24.de/Suche/shape/wohnung-mieten?price=-2300.0"],
      ["immoscout24", "not a url"],
    ];
    for (const [p, u] of bad) expect("error" in normalizeSavedSearchUrl(p, u)).toBe(true);
  });

  test("entries are deduplicated after normalisation and labels are cut to one short line", () => {
    const res = validateEntries("immowelt", [{ url: IW, label: "10963\n (+5)" }, IW.replace("&m=saved_search_card-slider-see_more-search_results", ""), "https://evil.example/"]);
    expect(res.accepted).toHaveLength(1);
    expect(res.accepted[0].label).toBe("10963 (+5)");
    expect(res.rejected.map((r) => r.reason)).toEqual(["duplicate", "host evil.example is not www.immowelt.de"]);
  });
});

describe("saved-search store", () => {
  test("replace swaps the list, add appends without duplicates, an empty import changes nothing", () => {
    const a = validateEntries("immowelt", [IW]).accepted;
    const b = validateEntries("immowelt", [IW.replace("POCODE1,POCODE2", "POCODE3")]).accepted;
    let s: SavedSearchStore = { version: 1, portals: {} };
    s = applyImport(s, "immowelt", a, "replace");
    s = applyImport(s, "immowelt", [...a, ...b], "add");
    expect(s.portals.immowelt).toHaveLength(2);
    s = applyImport(s, "immowelt", b, "replace");
    expect(s.portals.immowelt!.map((x) => x.url)).toEqual([b[0].url]);
    expect(applyImport(s, "immowelt", [], "replace")).toBe(s);
  });

  test("round-trips through the file; a missing or corrupt file reads as empty", () => {
    const dir = temp();
    const path = join(dir, "saved-searches.json");
    expect(loadSavedSearches(path).portals).toEqual({});
    const s = applyImport({ version: 1, portals: {} }, "immoscout24", validateEntries("immoscout24", [IS]).accepted, "add");
    saveSavedSearches(s, path);
    expect(loadSavedSearches(path)).toEqual(s);
    writeFileSync(path, "{not json");
    expect(loadSavedSearches(path).portals).toEqual({});
  });

  test("the CLI adds a URL from stdin and lists it", async () => {
    const dir = temp();
    const env = { ...process.env, BERLIN_FLATS_STATE_DIR: dir };
    const script = join(import.meta.dir, "..", "saved-searches.ts");
    const add = Bun.spawn(["bun", script, "--portal", "immoscout24", "--add", "--stdin", "--label", "19 postcodes"], { env, stdin: new Blob([IS + "\n"]), stdout: "pipe" });
    expect(await add.exited).toBe(0);
    expect(JSON.parse(await new Response(add.stdout).text())).toMatchObject({ accepted: 1, stored: 1 });
    const stored = JSON.parse(readFileSync(join(dir, "saved-searches.json"), "utf8"));
    expect(stored.portals.immoscout24[0].label).toBe("19 postcodes");
    const bad = Bun.spawn(["bun", script, "--portal", "immowelt", "--add", "--url", "https://evil.example/"], { env, stdout: "pipe" });
    expect(await bad.exited).toBe(2);
  });
});

describe("browser-plan from saved searches", () => {
  const planCfg: PluginConfig = { ...cfg, portals: { enabled: cfg.portals.enabled }, search: { ...cfg.search, districts: ["Schöneberg", "Kreuzberg"] } };
  const store = (): SavedSearchStore => ({
    version: 1,
    portals: {
      immowelt: validateEntries("immowelt", [{ url: IW, label: "10963 (+5)" }, { url: IW.replace("POCODE1,POCODE2", "POCODE3"), label: "10585 (+5)" }]).accepted,
      immoscout24: validateEntries("immoscout24", [{ url: IS, label: "19 postcodes" }]).accepted,
    },
  });

  test("a portal with saved searches is swept from them, in stored order, with its usual recipe", () => {
    const plan = buildPlan(planCfg, [], store());
    const iw = plan.filter((e) => e.portal === "immowelt");
    expect(iw.map((e) => [e.source, e.district])).toEqual([["saved", "10963 (+5)"], ["saved", "10585 (+5)"]]);
    expect(iw[0].recipe.endsWith("browser-recipes/immowelt.js")).toBe(true);
    const is = plan.filter((e) => e.portal === "immoscout24");
    expect(is).toHaveLength(1);
    expect(is[0].url).toContain("/Suche/shape/");
  });

  test("a portal without saved searches keeps the built URLs; inberlinwohnen is never replaced", () => {
    const s = store();
    delete s.portals.immoscout24;
    const plan = buildPlan(planCfg, [], s);
    expect(plan.filter((e) => e.portal === "immoscout24").every((e) => e.source === "built")).toBe(true);
    expect(plan.filter((e) => e.portal === "inberlinwohnen")).toEqual([expect.objectContaining({ source: "built", district: null })]);
  });

  test("no store means the built plan, unchanged", () => {
    expect(buildPlan(planCfg, [], null)).toEqual(buildPlan(planCfg));
    expect(buildPlan(planCfg).every((e) => e.source === "built")).toBe(true);
  });
});

describe("a listing seen through a saved search and the regular sweep is stored once", () => {
  test("same Immowelt expose from both plans: 1 new, then a duplicate", () => {
    resetDbForTests();
    getDb(join(temp(), "state.db"));
    const row: RawListing = {
      portal: "immowelt", external_id: "8ab31dbb-6db8-49cb-9a30-a48f22ad4b6f",
      url: "https://www.immowelt.de/expose/8ab31dbb-6db8-49cb-9a30-a48f22ad4b6f",
      title: "Wohnung zur Miete", cold_rent: 1900, warm_rent: null, rooms: 3, sqm: 92, district: "Kreuzberg", postcode: "10963",
    };
    const viaSaved = ingestListings([row], { channel: "chrome", portal: "immowelt" }, cfg);
    const viaSweep = ingestListings([{ ...row, url: row.url.toUpperCase().replace("HTTPS://WWW.IMMOWELT.DE", "https://www.immowelt.de") }], { channel: "chrome", portal: "immowelt" }, cfg);
    expect(viaSaved.new).toHaveLength(1);
    expect(viaSweep.new).toHaveLength(0);
    expect(getDb().query("SELECT COUNT(*) AS n FROM listings WHERE portal='immowelt'").get()).toEqual({ n: 1 });
  });
});
