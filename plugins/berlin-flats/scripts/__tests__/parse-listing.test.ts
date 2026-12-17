import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDetail, parseGermanDate, parseSearchResults } from "../parse-listing.ts";
import { canonicalExternalId } from "../ids.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
const searchFixture = fixture("kleinanzeigen-search.html");
const detail1Fixture = fixture("kleinanzeigen-detail-1.html");
const detail2Fixture = fixture("kleinanzeigen-detail-2.html");

// Minimal card in the current Kleinanzeigen layout (no stable class names: structure only).
const kleinanzeigenSearchHtml = `
<html><body>
<article data-adid="2912345678"><div><a href="/s-anzeige/wohnung-mitte/2912345678-203-456"></a></div>
  <div><div><div><span>10115 Mitte</span></div></div>
  <div><h3><a href="/s-anzeige/wohnung-mitte/2912345678-203-456">Schöne Altbauwohnung Mitte</a></h3>
  <p>Altbau mit Balkon und Stuck...</p><p>65 m² · 2 Zi.</p><div><p>1.800 €</p></div></div></div></article>
<article data-adid="2987654321"><div><a href="/s-anzeige/wg-zimmer/2987654321-203-789"></a></div>
  <div><div><div><span>10961 Kreuzberg</span></div></div>
  <div><h3><a href="/s-anzeige/wg-zimmer/2987654321-203-789">WG Zimmer Kreuzberg</a></h3><p>500 €</p></div></div></article>
<article data-adid="2999999999"><div><a href="/s-anzeige/fahrrad/2999999999-217-789"></a></div>
  <div><h3><a href="/s-anzeige/fahrrad/2999999999-217-789">Fahrrad</a></h3></div></article>
</body></html>`;

const kleinanzeigenDetailHtml = `
<html><body>
<h1 id="viewad-title">Helle 2-Zimmer-Wohnung Mitte</h1>
<h2 id="viewad-price">1.350 €</h2>
<span id="viewad-locality">10115 Berlin Mitte</span>
<p id="viewad-description-text">Schöne Altbauwohnung mit Balkon.</p>
<ul class="addetailslist">
  <li class="addetailslist--detail">
    <span class="addetailslist--detail--title">Wohnfläche</span>
    <span class="addetailslist--detail--value">65 m²</span>
  </li>
  <li class="addetailslist--detail">
    <span class="addetailslist--detail--title">Zimmer</span>
    <span class="addetailslist--detail--value">2</span>
  </li>
</ul>
<meta property="og:url" content="https://www.kleinanzeigen.de/s-anzeige/test/789-101" />
</body></html>`;

function encodeWireSnapshot(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const inberlinwohnenItem = {
  id: 18588,
  title: "Wir erneuern den Boden für Sie!",
  deeplink: "https://www.gewobag.de/fuer-mietinteressentinnen/mietangebote/7100-74804-0301-0034",
  rooms: "3,5",
  area: "83,10",
  rentNet: "670,03",
  rentGross: 870.03,
  createdAt: "2026-07-01T16:31:04.000000Z",
  address: [
    { street: "Leubnitzer Weg", number: "11", zipCode: "13593", district: "Spandau" },
    { s: "arr" },
  ],
};

const inberlinwohnenSearchHtml = `
<html><body>
<div wire:id="a1" wire:snapshot="${encodeWireSnapshot({ data: { item: [inberlinwohnenItem, { s: "arr" }] } })}"></div>
<div wire:id="a2" wire:snapshot="${encodeWireSnapshot({ data: { unrelated: true } })}"></div>
<div wire:id="a3" wire:snapshot="${encodeWireSnapshot({ data: { item: [{ s: "arr" }] } })}"></div>
</body></html>`;

describe("parseSearchResults", () => {
  test("parses Kleinanzeigen apartment cards and skips adjacent categories", () => {
    const results = parseSearchResults(kleinanzeigenSearchHtml, "kleinanzeigen");
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      portal: "kleinanzeigen",
      external_id: "2912345678",
      title: "Schöne Altbauwohnung Mitte",
      cold_rent: 1800,
      sqm: 65,
      rooms: 2,
      district: "Mitte",
      postcode: "10115",
    });
    expect(results[0].url).toBe("https://www.kleinanzeigen.de/s-anzeige/wohnung-mitte/2912345678-203-456");
  });

  test("real search page: at least 20 cards, one per ad, each id equal to the canonical id of its url", () => {
    const cards = parseSearchResults(searchFixture, "kleinanzeigen");
    expect(cards.length).toBeGreaterThanOrEqual(20);
    expect(new Set(cards.map((c) => c.external_id)).size).toBe(cards.length);
    for (const c of cards) {
      expect(c.external_id).toBe(canonicalExternalId("kleinanzeigen", c.url));
      expect(c.title).toBeTruthy();
      expect(c.postcode).toMatch(/^1\d{4}$/);
    }
  });

  test("real search page: card fields (rent, size, rooms, district) are read from the card", () => {
    const card = parseSearchResults(searchFixture, "kleinanzeigen").find((c) => c.external_id === "3601821914")!;
    expect(card).toMatchObject({ title: "2 Zim. Wohnung in Berlin Mitte", cold_rent: 1200, sqm: 45.7, rooms: 2, district: "Mitte", postcode: "10115" });
    const withSize = parseSearchResults(searchFixture, "kleinanzeigen").filter((c) => c.sqm != null && c.rooms != null);
    expect(withSize.length / parseSearchResults(searchFixture, "kleinanzeigen").length).toBeGreaterThan(0.85);
  });

  test("returns an empty array for malformed HTML", () => {
    expect(parseSearchResults("<html>", "kleinanzeigen")).toEqual([]);
  });
});

describe("parseSearchResults — inberlinwohnen", () => {
  test("extracts complete listings from Livewire wire:snapshot blobs, skipping non-item and marker-only snapshots", () => {
    const results = parseSearchResults(inberlinwohnenSearchHtml, "inberlinwohnen");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      portal: "inberlinwohnen",
      external_id: "18588",
      url: "https://www.gewobag.de/fuer-mietinteressentinnen/mietangebote/7100-74804-0301-0034",
      title: "Wir erneuern den Boden für Sie!",
      cold_rent: 670.03,
      warm_rent: 870.03,
      sqm: 83.1,
      rooms: 3.5,
      district: "Spandau",
      posted_at: "2026-07-01T16:31:04.000000Z",
    });
  });

  test("returns an empty array when no wire:snapshot attributes are present", () => {
    expect(parseSearchResults("<html><body>no listings here</body></html>", "inberlinwohnen")).toEqual([]);
  });

  test("handles an ampersand in a title without breaking JSON decoding", () => {
    const html = `<div wire:snapshot="${encodeWireSnapshot({ data: { item: [{ ...inberlinwohnenItem, id: 999, title: "Wohnung & Garten" }, { s: "arr" }] } } )}"></div>`;
    const results = parseSearchResults(html, "inberlinwohnen");
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("Wohnung & Garten");
  });
});

describe("parseGermanDate", () => {
  const winter = new Date("2026-12-17T10:00:00Z"); // 11:00 in Berlin
  test("Heute and Gestern become ISO timestamps against the fetch time", () => {
    expect(parseGermanDate("Heute, 09:04", winter)).toBe("2026-12-17T09:04:00+01:00");
    expect(parseGermanDate("Gestern, 18:30", winter)).toBe("2026-12-16T18:30:00+01:00");
  });
  test("uses the Berlin date and offset, also in summer and around midnight", () => {
    expect(parseGermanDate("Heute, 09:04", new Date("2026-07-15T10:00:00Z"))).toBe("2026-07-15T09:04:00+02:00");
    expect(parseGermanDate("Heute, 00:10", new Date("2026-12-16T23:30:00Z"))).toBe("2026-12-17T00:10:00+01:00");
  });
  test("a dd.mm.yyyy date becomes an ISO date; anything else is null", () => {
    expect(parseGermanDate("17.12.2026", winter)).toBe("2026-12-17");
    expect(parseGermanDate("Heute", winter)).toBeNull();
    expect(parseGermanDate("irgendwann", winter)).toBeNull();
    expect(parseGermanDate("", winter)).toBeNull();
  });
});

describe("parseDetail — real Kleinanzeigen pages", () => {
  const now = new Date("2026-12-17T10:00:00Z");
  test("flat 1: rent, size, rooms, district once, posting date, canonical id", () => {
    const d = parseDetail(detail1Fixture, "kleinanzeigen", "https://www.kleinanzeigen.de/s-anzeige/2-zim-wohnung-in-berlin-mitte/3601821914-203-9668", now);
    expect(d).toMatchObject({ title: "2 Zim. Wohnung in Berlin Mitte", cold_rent: 1200, warm_rent: 1200, sqm: 45.7, rooms: 2, district: "Mitte", postcode: "10115", external_id: "3601821914", posted_at: "2026-12-17" });
    expect(d.description).toContain("Küche, Bad, Balkon, Keller");
  });
  test("flat 2: size, rooms and warm rent from the detail list", () => {
    const d = parseDetail(detail2Fixture, "kleinanzeigen", "https://www.kleinanzeigen.de/s-anzeige/wir-setzen-auf-qualitaet/3589280874-203-25903", now);
    expect(d).toMatchObject({ cold_rent: 1300, warm_rent: 1600, sqm: 70, rooms: 2, district: "Lichterfelde", postcode: "12203", external_id: "3589280874" });
  });
  test("card id and detail id agree for the same ad", () => {
    const card = parseSearchResults(searchFixture, "kleinanzeigen").find((c) => c.external_id === "3589280874")!;
    const d = parseDetail(detail2Fixture, "kleinanzeigen", card.url, now);
    expect(d.external_id).toBe(card.external_id);
  });
});

describe("parseDetail — JSON-LD first", () => {
  test("reads rent, size and rooms from an offer/residence JSON-LD block, ignoring image blocks", () => {
    const html = `<html><head>
      <script type="application/ld+json">{"@type":"ImageObject","title":"noise"}</script>
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Ruhige 3-Zimmer-Wohnung","description":"Schön","offers":{"@type":"Offer","price":"1500.00"},"floorSize":{"@type":"QuantitativeValue","value":"80"},"numberOfRooms":3}</script>
      </head><body><h1 id="viewad-title">Titel aus dem DOM</h1></body></html>`;
    const d = parseDetail(html, "kleinanzeigen", "https://www.kleinanzeigen.de/s-anzeige/x/111-203-1");
    expect(d).toMatchObject({ title: "Ruhige 3-Zimmer-Wohnung", cold_rent: 1500, sqm: 80, rooms: 3 });
  });
  test("the detail list fills what JSON-LD lacks", () => {
    const html = `<html><head><script type="application/ld+json">{"@type":"Product","name":"X","offers":{"price":900}}</script></head><body>
      <ul><li class="addetailslist--detail">Wohnfläche<span class="addetailslist--detail--value"> 61 m²</span></li>
      <li class="addetailslist--detail">Zimmer<span class="addetailslist--detail--value"> 2,5</span></li></ul></body></html>`;
    const d = parseDetail(html, "kleinanzeigen", "https://www.kleinanzeigen.de/s-anzeige/x/111-203-1");
    expect(d).toMatchObject({ cold_rent: 900, sqm: 61, rooms: 2.5 });
  });
});

describe("parseDetail", () => {
  test("parses Kleinanzeigen detail pages", () => {
    const detail = parseDetail(
      kleinanzeigenDetailHtml,
      "kleinanzeigen",
      "https://www.kleinanzeigen.de/s-anzeige/test/789-101",
    );
    expect(detail.title).toBe("Helle 2-Zimmer-Wohnung Mitte");
    expect(detail.cold_rent).toBe(1350);
    expect(detail.sqm).toBe(65);
    expect(detail.rooms).toBe(2);
    expect(detail.external_id).toBe("789");
  });

  test("parses a listing whose title contains the literal text &quot;Altbau&quot; (double-encoded as &amp;quot;)", () => {
    const title = "&quot;Altbau&quot; in Schöneberg";
    const encoded = encodeWireSnapshot({ data: { item: [{ ...inberlinwohnenItem, id: 1001, title }, { s: "arr" }] } });
    expect(encoded).toContain("&amp;quot;Altbau&amp;quot;");
    const results = parseSearchResults(`<div wire:snapshot="${encoded}"></div>`, "inberlinwohnen");
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe(title);
  });
});
