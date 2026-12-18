import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSearchUrls } from "../hunt.ts";
import { parseImmoscoutAreaCount, parseSearchResults } from "../parse-listing.ts";
import { hasTerm } from "../prefs.ts";
import { categoryOptions, classifyCategory } from "../extract.ts";

const html = readFileSync(join(import.meta.dir, "fixtures", "immoscout-search-cards.html"), "utf8");

const criteria = { max_warm_rent_eur: 2000, min_rooms: 3, min_sqm: 100, districts: ["Schöneberg"] };

describe("ImmoScout24 search URL", () => {
  test("Schöneberg equals the URL verified live in Chrome (2026-12-18)", () => {
    expect(buildSearchUrls("immoscout24", criteria)).toEqual([
      "https://www.immobilienscout24.de/Suche/de/berlin/berlin/tempelhof-schoeneberg/schoeneberg/wohnung-mieten?price=-2000.0&pricetype=calculatedtotalrent&numberofrooms=3.0-&livingspace=100.0-&sorting=2",
    ]);
  });

  test("every configured district gets Bezirk and Ortsteil in the path; unmapped ones are skipped", () => {
    const urls = buildSearchUrls("immoscout24", { ...criteria, districts: ["Kreuzberg", "Prenzlauer Berg", "Wilmersdorf", "Atlantis"] });
    expect(urls.map((u) => u.split("/Suche/de/")[1].split("/wohnung-mieten")[0])).toEqual([
      "berlin/berlin/friedrichshain-kreuzberg/kreuzberg",
      "berlin/berlin/pankow/prenzlauer-berg",
      "berlin/berlin/charlottenburg-wilmersdorf/wilmersdorf",
    ]);
  });
});

describe("ImmoScout24 card parsing and noise filters", () => {
  const cards = parseSearchResults(html, "immoscout24");
  const byId = (id: string) => cards.find((c) => c.external_id === id)!;
  const strict = categoryOptions({ contract_type: ["unbefristet"] });
  const cat = (id: string, opts = strict) => classifyCategory(byId(id).title, byId(id).description, opts);

  test("one card per unique expose link, with fields from the card text", () => {
    expect(cards.map((c) => c.external_id)).toEqual(["100000001", "100000002", "100000003", "100000004", "100000005", "100000006", "100000007"]);
    const c = byId("100000005");
    expect(c).toMatchObject({ warm_rent: 1900, sqm: 102, rooms: 3, district: "Schöneberg", url: "https://www.immobilienscout24.de/expose/100000005" });
  });

  test("cards after the angrenzende Regionen heading are tagged spillover; a repeated in-area card is not", () => {
    expect(cards.filter((c) => c.spillover).map((c) => c.external_id)).toEqual(["100000006", "100000007"]);
    expect(byId("100000005").spillover).toBeUndefined();
  });

  test("in-area count comes from the h1 or title", () => {
    expect(parseImmoscoutAreaCount(html)).toBe(13);
    expect(parseImmoscoutAreaCount("<html><body><h1>5 Mietwohnungen in Wilmersdorf (Berlin)</h1></body></html>")).toBe(5);
    expect(parseImmoscoutAreaCount("<html><body><h1>Nichts</h1></body></html>")).toBeNull();
  });

  test("a price range is not a rent", () => {
    expect(byId("100000002").warm_rent).toBeNull();
  });

  test("Tauschwohnung is a swap (existing rule reused)", () => expect(cat("100000001")).toBe("swap"));
  test("Nachvermietung with a price range is not a live advert", () => expect(cat("100000002")).toBe("nachvermietung"));
  test("deaktiviert vor N T. is deactivated", () => expect(cat("100000003")).toBe("deactivated"));
  test("Befristetet (misspelt) is rejected when the profile wants unbefristet", () => expect(cat("100000004")).toBe("fixed_term"));
  test("Befristet is kept when the profile accepts befristet", () => {
    expect(cat("100000004", categoryOptions({ contract_type: ["unbefristet", "befristet"] }))).toBe("flat");
  });
  test("a clean card stays a flat", () => expect(cat("100000005")).toBe("flat"));
  test("Nachvermietung without a price range is not filtered", () => {
    expect(classifyCategory("Nachvermietung ab Aug. 3 Zimmer", "1.500 € 100 m² 3 Zi.", strict)).toBe("flat");
  });
  test("unbefristet is never fixed-term", () => {
    expect(classifyCategory("Wohnung", "unbefristeter Mietvertrag, keine Befristung", strict)).toBe("flat");
  });

  test("Zwischenmiete is rejected by the existing furnished_temp rule (sublet)", () => {
    expect(cat("100000007")).toBe("furnished_temp");
    expect(classifyCategory("Wohnung zur Untermiete", "", strict)).toBe("furnished_temp");
  });
});

describe("WG deal breaker", () => {
  test.each([
    "Big City Life – 5 Zimmer. 1 WG",
    "Five Rooms, One Vibe – WG-Living",
    "Frisch renovierte Wohnung sucht neue Mieter, WG-Geeignet",
  ])("matches %s", (text) => expect(hasTerm(text.toLowerCase(), "WG")).toBe(true));

  test.each(["Helle Wohnung am Park", "Gewerbe nicht gestattet", "Wohnungstausch"])("does not match %s", (text) => {
    expect(hasTerm(text.toLowerCase(), "WG")).toBe(false);
  });
});
