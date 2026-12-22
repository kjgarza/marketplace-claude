import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getDb, resetDbForTests, setVerdict, insertIfNew, migrateCanonicalIds } from "../db.ts";
import { ingestListings } from "../ingest.ts";
import { testConfig } from "./test-config.ts";
import { canonicalExternalId } from "../ids.ts";
import { classifyCategory, detectWbs, extractFromText, studentTagNote } from "../extract.ts";
import { matchDistrict, normalizePostcode } from "../districts.ts";
import { evaluatePrefs } from "../prefs.ts";
import { fitScore } from "../fit-score.ts";
import { parseSearchResults, parseDetail } from "../parse-listing.ts";
import { groupListings, footerLine } from "../report.ts";
import type { RawListing } from "../types.ts";

let tempDir: string | undefined;
const cfg = testConfig();

function useTempDb() {
  resetDbForTests();
  tempDir = mkdtempSync(join(tmpdir(), "berlin-flats-ingest-"));
  getDb(join(tempDir, "state.db"));
}
afterEach(() => {
  resetDbForTests();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

const flat = (over: Partial<RawListing> = {}): RawListing => ({
  portal: "kleinanzeigen",
  url: "https://www.kleinanzeigen.de/s-anzeige/schoene-altbauwohnung/2743889912-203-3331",
  title: "Schöne Altbauwohnung 4 Zimmer 110 m²",
  description: "Altbau mit Balkon",
  cold_rent: 1700,
  warm_rent: 1950,
  district: "10827 Berlin - Schöneberg",
  ...over,
});

describe("canonicalExternalId", () => {
  test("card and detail agree on the Kleinanzeigen id (B1)", () => {
    expect(canonicalExternalId("kleinanzeigen", "https://www.kleinanzeigen.de/s-anzeige/x/2743889912-203-3331")).toBe("2743889912");
    expect(canonicalExternalId("immoscout24", "https://www.immobilienscout24.de/expose/169077787?x=1")).toBe("169077787");
    expect(canonicalExternalId("inberlinwohnen", "https://www.gewobag.de/a/b", "18588")).toBe("18588");
    expect(canonicalExternalId("degewo", "https://www.degewo.de/immosuche/details/foo-bar/")).toBe("foo-bar");
  });

  test("municipal companies: the slug of the detail path, same from a card link or a detail URL", () => {
    expect(canonicalExternalId("wbm", "https://www.wbm.de/wohnungen-berlin/angebote/details/wbs-160-perfekt/")).toBe("wbs-160-perfekt");
    expect(canonicalExternalId("gesobau", "https://www.gesobau.de/mieten/wohnungssuche/detailseite/Zossener-Strasse-10-03243-00002-1013-370ae914/")).toBe("zossener-strasse-10-03243-00002-1013-370ae914");
    expect(canonicalExternalId("degewo", "https://www.degewo.de/immosuche/details/foo-bar?x=1#y")).toBe("foo-bar");
  });
});

describe("bug regression: inberlinwohnen rent parse", () => {
  test("a German thousands dot reads as 1,118, not 1.118", () => {
    const item = { id: 1, title: "Altbau", deeplink: "https://www.howoge.de/x", rooms: "3", area: "83,10", rentNet: "1.118", rentGross: 1362.07, address: [{ zipCode: "10827", district: "Schöneberg" }] };
    const snap = JSON.stringify({ data: { item: [item, { s: "arr" }] } }).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const [l] = parseSearchResults(`<div wire:snapshot="${snap}"></div>`, "inberlinwohnen");
    expect(l.cold_rent).toBe(1118);
    expect(l.warm_rent).toBe(1362.07);
    expect(l.sqm).toBe(83.1);
  });
});

describe("bug regression: WBS listings are dropped", () => {
  test("detectWbs respects negation", () => {
    expect(detectWbs("Ankommen mit WBS 220")).toBe(true);
    expect(detectWbs("Schöne Wohnung ohne WBS")).toBe(false);
    expect(detectWbs("Wohnung", "WBS nicht erforderlich")).toBe(false);
    expect(detectWbs("Wohnung mit Wohnberechtigungsschein")).toBe(true);
  });

  test("an inberlinwohnen WBS card is stored filtered with wbs_required", () => {
    useTempDb();
    const res = ingestListings([{
      portal: "inberlinwohnen", url: "https://www.howoge.de/wbs-flat", title: "Ankommen mit WBS 220",
      external_id: "77", cold_rent: 600, warm_rent: 800, sqm: 105, rooms: 3, district: "Schöneberg", postcode: "10827",
    }], { channel: "chrome", portal: "inberlinwohnen" }, cfg);
    expect(res.new[0].verdict).toBe("filtered");
    expect(res.new[0].reject_reason).toBe("wbs_required");
  });

  test("a WBS card parsed from the finder carries the marker through to ingest", () => {
    useTempDb();
    const item = { id: 5, title: "Ankommen mit WBS 220", deeplink: "https://www.howoge.de/y", rooms: "3", area: "105,0", rentNet: "600,00", rentGross: 800, address: [{ zipCode: "10827", district: "Schöneberg" }] };
    const snap = JSON.stringify({ data: { item: [item, { s: "arr" }] } }).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const [card] = parseSearchResults(`<div wire:snapshot="${snap}"></div>`, "inberlinwohnen");
    expect(card.description).toBe("WBS erforderlich");
    const res = ingestListings([{ ...card, title: card.title ?? "" } as RawListing], { channel: "http", portal: "inberlinwohnen" }, cfg);
    expect(res.new[0].reject_reason).toBe("wbs_required");
  });
});

describe("bug regression: postcode is stored", () => {
  test("inberlinwohnen zipCode and Kleinanzeigen locality both reach the DB", () => {
    useTempDb();
    const html = `<div id="viewad-locality">10827 Berlin - Schöneberg</div><h1 id="viewad-title">Altbau</h1>`;
    const detail = parseDetail(html, "kleinanzeigen", "https://www.kleinanzeigen.de/s-anzeige/x/2743889912-203-3331");
    expect(detail.postcode).toBe("10827");
    expect(detail.district).toBe("Schöneberg");
    expect(detail.external_id).toBe("2743889912");

    ingestListings([flat({ district: "Schöneberg", postcode: undefined })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    ingestListings([{ portal: "inberlinwohnen", url: "https://www.howoge.de/z", title: "Flat", external_id: "9", postcode: "10405", district: "Prenzlauer Berg", sqm: 100, rooms: 3, warm_rent: 1900 }], { channel: "http", portal: "inberlinwohnen" }, cfg);
    const rows = getDb().query("SELECT portal, postcode FROM listings ORDER BY id").all() as Array<{ portal: string; postcode: string | null }>;
    expect(rows).toEqual([{ portal: "kleinanzeigen", postcode: null }, { portal: "inberlinwohnen", postcode: "10405" }]);
  });

  test("a postcode in the district text is extracted", () => {
    useTempDb();
    const res = ingestListings([flat()], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(res.new[0].postcode).toBe("10827");
    expect(res.new[0].district).toBe("Schöneberg");
  });
});

describe("ingestListings", () => {
  test("a second ingest of the same listings yields 0 new", () => {
    useTempDb();
    const first = ingestListings([flat()], { channel: "http", portal: "kleinanzeigen" }, cfg);
    const second = ingestListings([flat()], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(first.new).toHaveLength(1);
    expect(second.new).toHaveLength(0);
    expect(second.duplicates).toBe(1);
  });

  test("the card URL and the detail URL (different tails) dedupe to one row", () => {
    useTempDb();
    ingestListings([flat({ url: "https://www.kleinanzeigen.de/s-anzeige/a/2743889912-203-3331" })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    const again = ingestListings([flat({ url: "https://www.kleinanzeigen.de/s-anzeige/a-renamed/2743889912-203-3331?x=1" })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(again.new).toHaveLength(0);
  });

  test("a verdict set by the user survives a re-ingest", () => {
    useTempDb();
    const [l] = ingestListings([flat()], { channel: "http", portal: "kleinanzeigen" }, cfg).new;
    setVerdict(l.id!, "rejected", "too dark");
    ingestListings([flat({ warm_rent: 1900 })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    const row = getDb().query("SELECT verdict, reject_reason, scam_score FROM listings WHERE id=$id").get({ $id: l.id } as never) as Record<string, unknown>;
    expect(row.verdict).toBe("rejected");
    expect(row.reject_reason).toBe("too dark");
  });

  test("re-ingest fills null fields only", () => {
    useTempDb();
    ingestListings([flat({ sqm: null, rooms: null, title: "Altbauwohnung" })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    const res = ingestListings([flat({ sqm: 112, rooms: 4, cold_rent: 9999, title: "Altbauwohnung" })], { channel: "chrome", portal: "kleinanzeigen" }, cfg);
    expect(res.updated).toBe(1);
    const row = getDb().query("SELECT sqm, rooms, cold_rent, completeness FROM listings").get() as Record<string, unknown>;
    expect(row).toEqual({ sqm: 112, rooms: 4, cold_rent: 1700, completeness: "complete" });
  });

  test("rejects bad rows with a reason", () => {
    useTempDb();
    const res = ingestListings([
      flat({ url: "" }), flat({ title: "" }),
      flat({ url: "https://evil.example.com/s-anzeige/x/1-203-1" }),
      flat({ sqm: "abc" as unknown as number }),
    ], { channel: "chrome", portal: "kleinanzeigen" }, cfg);
    expect(res.rejected.map((r) => r.reason)).toEqual(["empty url", "empty title", "host not allowed for portal kleinanzeigen", "non-numeric sqm"]);
    expect(res.new).toHaveLength(0);
  });

  test("junk categories are stored filtered with the category as reason", () => {
    useTempDb();
    const mk = (n: number, title: string, description = "") => flat({ url: `https://www.kleinanzeigen.de/s-anzeige/x/${n}-203-3331`, title, description });
    const res = ingestListings([
      mk(1, "Tauschwohnung 4 Zimmer 110 m²"), mk(2, "Suche 4-Zimmer Wohnung in Schöneberg"),
      mk(3, "Möblierte Wohnung 110 m²"), mk(4, "WG-Zimmer in Kreuzberg"),
      mk(5, "Wohnung 110 m² 4 Zimmer", "Heizungsaustausch erfolgt 2024, unbefristet"),
    ], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(res.new.map((l) => l.reject_reason ?? "flat")).toEqual(["swap", "wanted", "furnished_temp", "room", "flat"]);
    expect(res.new[4].verdict).toBe("pending");
  });
});

describe("card-only listings and detail refresh", () => {
  const http = { channel: "http" as const, portal: "kleinanzeigen" };
  const q = (id: number) => getDb().query("SELECT verdict, reject_reason, completeness, detail_fetched_at, verdict_at FROM listings WHERE external_id=$e").get({ $e: String(id) } as never) as Record<string, unknown>;
  const url = (n: number) => `https://www.kleinanzeigen.de/s-anzeige/x/${n}-203-3331`;

  test("a rejected listing stays rejected after re-ingest", () => {
    useTempDb();
    ingestListings([flat({ url: url(11), sqm: 40, rooms: 2 })], http, cfg);
    expect(q(11).verdict).toBe("filtered");
    ingestListings([flat({ url: url(11), sqm: 40, rooms: 2, has_detail: true, description: "Altbau, helle Wohnung" })], http, cfg);
    expect(q(11).verdict).toBe("filtered");
    expect(q(11).reject_reason).toBe("rooms");
  });

  test("a card-only listing is stored incomplete with no detail timestamp", () => {
    useTempDb();
    const res = ingestListings([flat({ url: url(12), sqm: 112, rooms: 4, has_detail: false })], http, cfg);
    expect(res.new[0].completeness).toBe("incomplete");
    expect(q(12).detail_fetched_at).toBeNull();
  });

  test("the detail pass completes it and can still reject it on the full description", () => {
    useTempDb();
    ingestListings([flat({ url: url(13), sqm: 112, rooms: 4, description: "Schöne Wohnung...", has_detail: false })], http, cfg);
    expect(q(13).verdict).toBe("pending");
    const res = ingestListings([flat({ url: url(13), sqm: 112, rooms: 4, description: "Schöne Wohnung. Es handelt sich um ein Tauschangebot.", has_detail: true })], http, cfg);
    expect(res.new).toHaveLength(0);
    expect(q(13)).toMatchObject({ verdict: "filtered", reject_reason: "swap" });
    expect(q(13).detail_fetched_at).not.toBeNull();
  });

  test("the detail pass completes a clean listing without changing its verdict", () => {
    useTempDb();
    ingestListings([flat({ url: url(14), sqm: null, rooms: null, has_detail: false })], http, cfg);
    expect(q(14).completeness).toBe("incomplete");
    ingestListings([flat({ url: url(14), sqm: 112, rooms: 4, has_detail: true })], http, cfg);
    expect(q(14)).toMatchObject({ verdict: "pending", completeness: "complete" });
  });

  test("a user verdict survives the detail pass", () => {
    useTempDb();
    const [l] = ingestListings([flat({ url: url(15), has_detail: false })], http, cfg).new;
    setVerdict(l.id!, "snoozed", "later");
    ingestListings([flat({ url: url(15), description: "Tauschangebot", has_detail: true })], http, cfg);
    expect(q(15)).toMatchObject({ verdict: "snoozed", reject_reason: "later" });
  });
});

describe("extract", () => {
  test("sqm and rooms from text", () => {
    expect(extractFromText("Helle 3-Zi Wohnung 85,5 qm")).toEqual({ sqm: 85.5, rooms: 3 });
    expect(extractFromText("3,5 Zimmer, 85 m²")).toEqual({ sqm: 85, rooms: 3.5 });
    expect(extractFromText("3 Zi. 85 m2")).toEqual({ sqm: 85, rooms: 3 });
    expect(extractFromText("Wohnung", "kein Hinweis")).toEqual({ sqm: null, rooms: null });
  });
  test("Heizungsaustausch is not a swap; unbefristet is not temporary", () => {
    expect(classifyCategory("Wohnung", "Heizungsaustausch geplant")).toBe("flat");
    expect(classifyCategory("Wohnung", "unbefristeter Mietvertrag, unmöbliert")).toBe("flat");
    expect(classifyCategory("Wohnungstausch Berlin")).toBe("swap");
    // A tenant looking for a successor offers a flat; only a seeker's ad is "wanted".
    expect(classifyCategory("1 Zimmer sucht Nachmieter!")).toBe("flat");
    expect(classifyCategory("2 Zimmer suchen Nachmieter")).toBe("flat");
    expect(classifyCategory("Suche 3 Zimmer Wohnung")).toBe("wanted");
    expect(classifyCategory("Zwischenmiete 3 Monate")).toBe("furnished_temp");
  });
  test("student-only housing is its own category; a sales line is not", () => {
    expect(classifyCategory("Nur für Studierende: WG-Zimmer auf dem GESOcampus")).toBe("student");
    expect(classifyCategory("Wohnung", "Wohnungen exklusiv für Studierende und Azubis")).toBe("student");
    expect(classifyCategory("Apartment im Studierendenwohnheim")).toBe("student");
    expect(classifyCategory("3 Zimmer Altbau", "Ideal für Studenten oder Paare")).toBe("flat");
    expect(studentTagNote(["Aufzug", "Für Studierende"])).toBe("Nur für Studierende");
    expect(studentTagNote(["Balkon", "Mit WBS"])).toBeNull();
  });
  test("a seeker of a Nachmieter-Wohnung is still a wanted ad", () => {
    expect(classifyCategory("Suche Nachmieterwohnung in Neukölln")).toBe("wanted");
    expect(classifyCategory("Suche Nachmieter-Wohnung 3 Zimmer")).toBe("wanted");
    expect(classifyCategory("Wir suchen Nachmietende für 2 Zimmer")).toBe("flat");
    expect(classifyCategory("Suche Nachmieterin ab März")).toBe("flat");
  });
  test("age-restricted senior housing is its own category; senior-friendly flats are not", () => {
    expect(classifyCategory("Seniorenresidenz Alt-Britz: barrierefreie 1-Zimmer-Wohnung, erst ab 60 Jahren")).toBe("senior");
    expect(classifyCategory("Wohnen in der Seniorenresidenz")).toBe("senior");
    expect(classifyCategory("Seniorenwohnung mit Service über SOPHIA")).toBe("senior");
    expect(classifyCategory("Komfortables Wohnen mit Service für Senioren")).toBe("senior");
    expect(classifyCategory("Zurücklehnen & genießen", "Wohnungen für Menschen ab 65 Jahren")).toBe("senior");
    expect(classifyCategory("1-Zimmer Wohnung - Für Senioren ab 60 Jahren")).toBe("senior");
    expect(classifyCategory("2 Zimmer", "Wohnungen für ältere Menschen mit WBS")).toBe("senior");
    expect(classifyCategory("4 Zimmer Altbau, seniorengerecht und barrierefrei")).toBe("flat");
    expect(classifyCategory("3 Zimmer", "Ruhige Hausgemeinschaft, auch für Senioren geeignet")).toBe("flat");
  });
  test("fills sqm and rooms on ingest", () => {
    useTempDb();
    const res = ingestListings([flat({ title: "Altbau 4 Zimmer 110 m²", sqm: null, rooms: null })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(res.new[0]).toMatchObject({ sqm: 110, rooms: 4, completeness: "complete" });
  });
});

describe("district aliases", () => {
  const d = ["Schöneberg", "Prenzlauer Berg", "Kreuzberg"];
  test("Friedenau and the postcode ranges map to the configured districts", () => {
    expect(matchDistrict(d, { district: "Friedenau" })).toBe("match");
    expect(matchDistrict(d, { postcode: "12161" })).toBe("match");
    expect(matchDistrict(d, { postcode: "10437" })).toBe("match");
    expect(matchDistrict(d, { postcode: "10961" })).toBe("match");
    expect(matchDistrict(d, { postcode: "13353", district: "Wedding" })).toBe("mismatch");
  });
  test("a Bezirk-only or bare Berlin district is unknown, not rejected or matched", () => {
    expect(matchDistrict(d, { district: "Berlin" })).toBe("unknown");
    expect(matchDistrict(d, { district: "Tempelhof-Schöneberg" })).toBe("unknown");
    expect(matchDistrict(d, { district: "Spandau" })).toBe("mismatch");
  });
  test("Berlin-only listings are kept and flagged incomplete", () => {
    useTempDb();
    const res = ingestListings([flat({ district: "Berlin", sqm: 110, rooms: 4 })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(res.new[0]).toMatchObject({ verdict: "pending", completeness: "incomplete" });
  });
});

describe("target postcodes", () => {
  // Tier A + tier B inside the Ring, from rocks/berlin-housing-prices/scripts/target_postcodes_map.py.
  const tierA = ["10783", "10825", "10827", "10823", "10777", "10963", "10961", "10997", "10999", "10965", "10407", "10247"];
  // Ring rule: inside the Ringbahn, or a Ringbahn station lies in the postcode.
  const tierBInsideRing = ["10585", "14057", "14059", "10625", "10627", "10587", "10717", "12161", "13347", "13353", "12435"];
  const tierC = ["10779", "10829", "10405", "10437", "10439", "10435", "10249", "10245", "10967"];
  const outsideRing = ["13349", "13351"];
  const leftOut = ["10781", "12159", "10969", "10409", "13355"];

  test("the config lists tier A and tier B on the Ring, and nothing else", () => {
    expect([...(cfg.search.postcodes ?? [])].sort()).toEqual([...tierA, ...tierBInsideRing].sort());
  });
  test("a listing postcode decides: listed matches, anything else is a mismatch", () => {
    const d = cfg.search.districts;
    const pcs = cfg.search.postcodes;
    for (const pc of [...tierA, ...tierBInsideRing]) expect(matchDistrict(d, { postcode: pc, district: "Schöneberg" }, pcs)).toBe("match");
    for (const pc of [...tierC, ...outsideRing, ...leftOut]) expect(matchDistrict(d, { postcode: pc, district: "Schöneberg" }, pcs)).toBe("mismatch");
  });
  test("without a postcode the district name can only reject, never confirm", () => {
    const d = cfg.search.districts;
    const pcs = cfg.search.postcodes;
    expect(matchDistrict(d, { district: "Schöneberg" }, pcs)).toBe("unknown");
    expect(matchDistrict(d, { district: "Berlin" }, pcs)).toBe("unknown");
    expect(matchDistrict(d, { district: "Spandau" }, pcs)).toBe("mismatch");
  });
  test("postcode format does not matter: number, padding or trailing city still match", () => {
    const pcs = cfg.search.postcodes;
    for (const pc of [10783, " 10783 ", "10783 Berlin"] as unknown as string[]) {
      expect(matchDistrict(cfg.search.districts, { postcode: pc }, pcs)).toBe("match");
    }
  });
  test("a stray 5-digit number in the ad text is not taken as the postcode", () => {
    useTempDb();
    const res = ingestListings([
      flat({ district: "Schöneberg", description: "Kaution 12000 EUR, Nähe Büro 10117 Mitte" }),
      flat({ url: "https://www.kleinanzeigen.de/s-anzeige/x/7-203-1", district: "Schöneberg", description: "Lage: Goltzstr. 5, 10781 Berlin" }),
      flat({ url: "https://www.kleinanzeigen.de/s-anzeige/x/8-203-1", district: "Berlin", postcode: 10827 as unknown as string }),
    ], { channel: "chrome", portal: "kleinanzeigen" }, cfg);
    expect(res.new[0]).toMatchObject({ postcode: null, verdict: "pending" });
    expect(res.new[1]).toMatchObject({ postcode: "10781", verdict: "filtered", reject_reason: "district" });
    expect(res.new[2]).toMatchObject({ postcode: "10827", verdict: "pending" });
  });
  test("normalizePostcode accepts numbers and padding, rejects non-postcodes", () => {
    expect(normalizePostcode(10827)).toBe("10827");
    expect(normalizePostcode(" 10827 ")).toBe("10827");
    expect(normalizePostcode("abc")).toBeNull();
    expect(normalizePostcode(null)).toBeNull();
  });
  test("ingest filters a tier C listing and keeps a postcode-less one as incomplete", () => {
    useTempDb();
    const res = ingestListings([
      flat({ district: "10779 Berlin - Schöneberg" }),
      flat({ url: "https://www.kleinanzeigen.de/s-anzeige/x/6-203-1", district: "Schöneberg" }),
    ], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(res.new[0]).toMatchObject({ postcode: "10779", verdict: "filtered", reject_reason: "district" });
    expect(res.new[1]).toMatchObject({ verdict: "pending", completeness: "incomplete" });
  });
});

describe("preferences: missing data and near misses", () => {
  const base = { portal: "x", url: "https://x.test", title: "Wohnung" };
  test("unknown size or rooms is kept and flagged incomplete, not rejected", () => {
    expect(evaluatePrefs({ ...base, district: "Schöneberg", warm_rent: 1800 }, cfg.search)).toMatchObject({ status: "match", incomplete: true });
  });
  test("inside the near-miss band on rent or size is a near miss; both at once is still a near miss", () => {
    const at = (warm_rent: number, sqm: number, search = cfg.search) =>
      evaluatePrefs({ ...base, district: "Schöneberg", warm_rent, sqm, rooms: 3 }, search);
    expect(at(2150, 110)).toMatchObject({ status: "near_miss", reason: "near_miss:rent" });
    expect(at(1900, 85)).toMatchObject({ status: "near_miss", reason: "near_miss:size" });
    // Near on BOTH rent and size used to be a reject; it is now routed to near misses.
    expect(at(2150, 85)).toMatchObject({ status: "near_miss", reason: "near_miss:rent+size" });
    // The market-median example against the old 100 m² floor: 92 m² at €2,150 warm.
    expect(at(2150, 92, { ...cfg.search, min_sqm: 100 })).toMatchObject({ status: "near_miss", reason: "near_miss:rent+size" });
    expect(at(2150, 92)).toMatchObject({ status: "near_miss", reason: "near_miss:rent" });
    // Beyond the band stays a hard reject.
    expect(at(2350, 110)).toMatchObject({ status: "reject", reason: "rent" });
    expect(at(1900, 75)).toMatchObject({ status: "reject", reason: "size" });
    expect(at(2350, 85).status).toBe("reject");
  });
  test("hard rejects stay hard even when rent and size are fine", () => {
    const l = { ...base, district: "Schöneberg", warm_rent: 1900, sqm: 110, rooms: 3 };
    expect(evaluatePrefs({ ...l, title: "Tauschwohnung Schöneberg" }, cfg.search).status).toBe("reject");
    expect(evaluatePrefs({ ...l, district: "Spandau" }, cfg.search)).toMatchObject({ status: "reject", reason: "district" });
  });
  test("room check: at least 3 rooms, no upper cap (165 m², 5 rooms at €2,124 cold is not rejected)", () => {
    expect(cfg.search.max_rooms).toBeUndefined();
    expect(evaluatePrefs({ ...base, district: "Schöneberg", warm_rent: 1900, sqm: 110, rooms: 2 }, cfg.search)).toMatchObject({ status: "reject", reason: "rooms" });
    const big = evaluatePrefs({ ...base, district: "Schöneberg", cold_rent: 2124, sqm: 165, rooms: 5 }, cfg.search);
    expect(big.reason).not.toBe("rooms");
    expect(big.status).toBe("near_miss"); // €2,124 cold is 6% over the cap: near miss, not a reject
  });
  test("near misses are grouped separately and stay pending", () => {
    useTempDb();
    const res = ingestListings([flat({ warm_rent: 2150, cold_rent: 1800, sqm: 110, rooms: 4 })], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(res.new[0]).toMatchObject({ verdict: "pending", reject_reason: "near_miss:rent" });
    const groups = groupListings(res.new);
    expect(groups.near_misses).toHaveLength(1);
    expect(groups.matches).toHaveLength(0);
  });
  test("footer line summarises filtered reasons", () => {
    useTempDb();
    const res = ingestListings([
      flat({ title: "Tausch 4 Zimmer 110 m²" }),
      flat({ url: "https://www.kleinanzeigen.de/s-anzeige/x/5-203-1", title: "Möbliert 4 Zimmer 110 m²" }),
    ], { channel: "http", portal: "kleinanzeigen" }, cfg);
    expect(footerLine("kleinanzeigen", "ok", 25, res.new)).toBe("kleinanzeigen ok 25 cards, 2 new, 2 filtered (1 swap, 1 furnished_temp)");
  });
});

describe("nice_to_have bonus", () => {
  const withPrefs = (nice: string[]) => ({ ...cfg, search: { ...cfg.search, keywords_required: [], nice_to_have: nice } });
  const kw = (l: Parameters<typeof fitScore>[0], nice = ["Altbau", "Balkon"]) =>
    fitScore(l, withPrefs(nice), new Date("2026-12-16")).factors.find((f) => f.code === "KEYWORDS")!.points;
  test("awards points proportionally, with Altbau and Balkon synonyms", () => {
    const b = { portal: "x", url: "https://x.test" };
    expect(kw({ ...b, title: "Altbau mit Balkon" })).toBe(10);
    expect(kw({ ...b, title: "Gründerzeit, Terrasse" })).toBe(10);
    expect(kw({ ...b, title: "Wohnung", description: "Baujahr 1912, Loggia" })).toBe(10);
    expect(kw({ ...b, title: "Altbau" })).toBe(5);
    expect(kw({ ...b, title: "Neubau" })).toBe(0);
  });
  test("is never a filter", () => {
    expect(evaluatePrefs({ portal: "x", url: "https://x.test", title: "Neubau", district: "Schöneberg", sqm: 110, rooms: 3, warm_rent: 1800 }, withPrefs(["Altbau"]).search).status).toBe("match");
  });
});

describe("migration: canonical Kleinanzeigen ids", () => {
  test("collapses card/detail duplicates, keeping the row with a verdict", () => {
    useTempDb();
    const db = getDb();
    const url = "https://www.kleinanzeigen.de/s-anzeige/x/2743889912-203-3331";
    insertIfNew({ portal: "kleinanzeigen", external_id: "2743889912-203-3331", url, verdict: "rejected" }, "t");
    insertIfNew({ portal: "kleinanzeigen", external_id: url, url, verdict: "pending" }, "t");
    migrateCanonicalIds(db);
    migrateCanonicalIds(db); // idempotent
    const rows = db.query("SELECT external_id, verdict FROM listings").all();
    expect(rows).toEqual([{ external_id: "2743889912", verdict: "rejected" }]);
  });
});
