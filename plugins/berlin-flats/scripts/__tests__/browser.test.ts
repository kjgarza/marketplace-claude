import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getDb, resetDbForTests } from "../db.ts";
import { ingestDetailText, ingestListings } from "../ingest.ts";
import { loadConfig } from "../config.ts";
import { canonicalExternalId } from "../ids.ts";
import { BROWSER_PORTALS, buildPlan, recipePath } from "../browser-plan.ts";
import { cleanCardLocation } from "../districts.ts";
import type { PluginConfig, RawListing } from "../types.ts";

const SCRIPTS = join(import.meta.dir, "..");
const fixture = (portal: string): RawListing[] =>
  JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "browser", `${portal}.json`), "utf8"));

let tempDir: string | undefined;
const cfg = loadConfig();

function useTempDb() {
  resetDbForTests();
  tempDir = mkdtempSync(join(tmpdir(), "berlin-flats-browser-"));
  getDb(join(tempDir, "state.db"));
}
afterEach(() => {
  resetDbForTests();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

const planCfg = (over: Partial<PluginConfig["search"]> = {}, browser?: string[]): PluginConfig => ({
  ...cfg,
  portals: { enabled: cfg.portals.enabled, ...(browser ? { browser } : {}) },
  search: { ...cfg.search, max_warm_rent_eur: 2000, min_rooms: 3, min_sqm: 90, districts: ["Schöneberg", "Kreuzberg"], ...over },
});

describe("browser-plan URL building", () => {
  test("one ImmoScout24 URL per configured district, equal to the URL verified live in Chrome", () => {
    const plan = buildPlan(planCfg(), ["immoscout24"]);
    expect(plan.map((e) => e.district)).toEqual(["Schöneberg", "Kreuzberg"]);
    expect(plan[0].url).toBe("https://www.immobilienscout24.de/Suche/de/berlin/berlin/tempelhof-schoeneberg/schoeneberg/wohnung-mieten?price=-2000.0&pricetype=calculatedtotalrent&numberofrooms=3.0-&livingspace=90.0-&sorting=2");
    expect(plan[1].url).toContain("/friedrichshain-kreuzberg/kreuzberg/wohnung-mieten?");
  });

  test("all six configured districts get an ImmoScout24 and an Immowelt entry; inberlinwohnen is one city-wide page", () => {
    const plan = buildPlan(cfg);
    expect(plan.filter((e) => e.portal === "immoscout24")).toHaveLength(cfg.search.districts!.length);
    expect(plan.filter((e) => e.portal === "immowelt").map((e) => e.url)).toContain("https://www.immowelt.de/suche/berlin-schoeneberg/wohnungen/mieten");
    expect(plan.filter((e) => e.portal === "inberlinwohnen")).toEqual([
      { portal: "inberlinwohnen", district: null, url: "https://www.inberlinwohnen.de/wohnungsfinder/", recipe: recipePath("inberlinwohnen") },
    ]);
  });

  test("criteria come from the config, not from the plan", () => {
    const [e] = buildPlan(planCfg({ max_warm_rent_eur: 1500, min_rooms: 2, min_sqm: 60, districts: ["Wilmersdorf"] }), ["immoscout24"]);
    expect(e.url).toContain("price=-1500.0&pricetype=calculatedtotalrent&numberofrooms=2.0-&livingspace=60.0-");
  });

  test("a district without a known slug is skipped, never guessed", () => {
    expect(buildPlan(planCfg({ districts: ["Atlantis"] }), ["immoscout24", "immowelt"])).toEqual([]);
  });

  test("[portals].browser narrows the portals and the argument narrows it further", () => {
    expect(new Set(buildPlan(planCfg({}, ["immowelt", "inberlinwohnen"])).map((e) => e.portal))).toEqual(new Set(["immowelt", "inberlinwohnen"]));
    expect(new Set(buildPlan(planCfg({}, ["immowelt", "inberlinwohnen"]), ["immowelt"]).map((e) => e.portal))).toEqual(new Set(["immowelt"]));
  });

  test("every portal has a recipe file, and recipes only read the page", () => {
    for (const portal of BROWSER_PORTALS) {
      const src = readFileSync(recipePath(portal), "utf8");
      expect(src).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|\.click\s*\(|\.submit\s*\(|\.value\s*=|\.innerHTML\s*=|WebSocket/);
      expect(src).toContain('"blocked"');
    }
  });
});

describe("recipe output fixtures (saved from the live Chrome run, 2026-12-18)", () => {
  for (const portal of BROWSER_PORTALS) {
    test(`${portal}: ingest accepts every row and a second ingest yields 0 new`, () => {
      useTempDb();
      const rows = fixture(portal);
      expect(rows.length).toBeGreaterThanOrEqual(5);
      for (const r of rows) {
        expect(r.url).toBeTruthy();
        expect(r.title).toBeTruthy();
        expect(r.cold_rent != null || r.warm_rent != null || (r.description ?? "").includes("€")).toBe(true);
      }
      const first = ingestListings(rows, { channel: "chrome", portal }, cfg);
      expect(first.rejected).toEqual([]);
      expect(first.new).toHaveLength(rows.length);
      const second = ingestListings(rows, { channel: "chrome", portal }, cfg);
      expect(second.new).toHaveLength(0);
      expect(second.duplicates).toBe(rows.length);
    });
  }

  test("canonical ids: expose id, immowelt expose slug, inberlinwohnen item id", () => {
    useTempDb();
    ingestListings(fixture("immoscout24"), { channel: "chrome", portal: "immoscout24" }, cfg);
    const ids = (getDb().query("SELECT external_id FROM listings WHERE portal='immoscout24'").all() as Array<{ external_id: string }>).map((r) => r.external_id);
    expect(ids).toContain("166260309");
    expect(canonicalExternalId("immowelt", "https://www.immowelt.de/expose/26YQE74GZQ1G?x=1")).toBe("26yqe74gzq1g");
    expect(canonicalExternalId("inberlinwohnen", "https://www.degewo.de/de/properties/W1300-21904-0017-0101.html", "25657")).toBe("25657");
  });

  test("ImmoScout24 noise is filtered by the shared rules: swaps, Nachvermietung ranges, fixed term", () => {
    useTempDb();
    const res = ingestListings(fixture("immoscout24"), { channel: "chrome", portal: "immoscout24" }, cfg);
    const reason = (id: string) => res.new.find((l) => l.external_id === id)?.reject_reason;
    expect(reason("400063293")).toBe("swap");
    expect(reason("400000206")).toBe("swap");
    expect(reason("173509557")).toBe("nachvermietung");
    expect(reason("166260309")).toBe("fixed_term");
  });

  test("a card from the neighbouring-regions section is dropped unless its district is configured", () => {
    useTempDb();
    const base = fixture("immoscout24")[0];
    const res = ingestListings([
      { ...base, external_id: "1", url: "https://www.immobilienscout24.de/expose/1", district: "Spandau", spillover: true },
      { ...base, external_id: "2", url: "https://www.immobilienscout24.de/expose/2", district: "Schöneberg", spillover: true },
    ], { channel: "chrome", portal: "immoscout24" }, cfg);
    expect(res.rejected).toEqual([{ url: "https://www.immobilienscout24.de/expose/1", reason: "spillover" }]);
    expect(res.new.map((l) => l.external_id)).toEqual(["2"]);
  });
});

describe("ingest host allowlist", () => {
  test("rejects a foreign host, a look-alike host, and a landlord host on the wrong portal", () => {
    useTempDb();
    const base = fixture("immoscout24")[0];
    const res = ingestListings([
      { ...base, url: "https://evil.example/expose/166260309" },
      { ...base, url: "https://immobilienscout24.de.evil.example/expose/166260309" },
      { ...base, url: "javascript:alert(1)" },
      { ...fixture("inberlinwohnen")[0], portal: "immowelt" },
    ], { channel: "chrome", portal: "immoscout24" }, cfg);
    expect(res.new).toHaveLength(0);
    expect(res.rejected).toHaveLength(4);
    expect(res.rejected.every((r) => r.reason.startsWith("host not allowed"))).toBe(true);
  });
});

describe("simulated wall", () => {
  test("a blocked page gives a footer line, no rows and a recorded run", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "berlin-flats-wall-"));
    const proc = Bun.spawn(["bun", join(SCRIPTS, "ingest.ts"), "--channel", "chrome", "--portal", "immoscout24", "--status", "blocked", "--reason", "bot check"], {
      env: { ...process.env, BERLIN_FLATS_STATE_DIR: tempDir }, stdout: "pipe", stderr: "pipe",
    });
    const out = JSON.parse(await new Response(proc.stdout).text());
    await proc.exited;
    expect(out.new).toEqual([]);
    expect(out.footer).toBe("immoscout24 blocked: bot check (not retried, nothing ingested)");
    resetDbForTests();
    const db = getDb(join(tempDir, "state.db"));
    expect(db.query("SELECT status, channel FROM runs WHERE portal='immoscout24'").all()).toEqual([{ status: "blocked", channel: "chrome" }]);
    expect((db.query("SELECT COUNT(*) AS n FROM listings").get() as { n: number }).n).toBe(0);
  });

  test("the CLI ingests several --file inputs and prints a footer", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "berlin-flats-cli-"));
    const rows = fixture("immowelt");
    writeFileSync(join(tempDir, "a.json"), JSON.stringify(rows.slice(0, 3)));
    writeFileSync(join(tempDir, "b.json"), JSON.stringify(rows.slice(3)));
    const run = async () => {
      const proc = Bun.spawn(["bun", join(SCRIPTS, "ingest.ts"), "--channel", "chrome", "--portal", "immowelt", "--file", join(tempDir!, "a.json"), "--file", join(tempDir!, "b.json")], {
        env: { ...process.env, BERLIN_FLATS_STATE_DIR: tempDir }, stdout: "pipe", stderr: "pipe",
      });
      const out = JSON.parse(await new Response(proc.stdout).text());
      await proc.exited;
      return out;
    };
    const first = await run();
    expect(first.new).toHaveLength(6);
    expect(first.footer).toMatch(/^immowelt ok 6 cards, 6 new, /);
    const second = await run();
    expect(second.new).toHaveLength(0);
    expect(second.footer).toContain("0 new");
  });
});

describe("detail enrichment from page text", () => {
  test("fills size and rooms the card lacked and judges the row again", () => {
    useTempDb();
    const base = fixture("immowelt")[0];
    const res = ingestListings([{ ...base, sqm: null, rooms: null, title: "Wohnung zur Miete - Berlin", external_id: "detail-1", url: "https://www.immowelt.de/expose/detail-1", has_detail: false }], { channel: "chrome", portal: "immowelt" }, cfg);
    const id = res.new[0].id!;
    expect(res.new[0].completeness).toBe("incomplete");
    const out = ingestDetailText(id, "Schöne 4 Zimmer Wohnung mit 110 m² in Schöneberg, 10827 Berlin.", cfg);
    expect(out).toMatchObject({ id, updated: true });
    const row = getDb().query("SELECT sqm, rooms, completeness FROM listings WHERE id=$id").get({ $id: id } as never) as { sqm: number; rooms: number; completeness: string };
    expect(row).toEqual({ sqm: 110, rooms: 4, completeness: "complete" });
  });

  test("an unknown id returns null", () => {
    useTempDb();
    expect(ingestDetailText(9999, "x", cfg)).toBeNull();
  });
});

describe("card location text (strings from the live Chrome acceptance run, 2026-12-18)", () => {
  test("cleanCardLocation keeps only the district", () => {
    const cases: Array<[string, string]> = [
      ["G Hauptstr. 158, Schöneberg", "Schöneberg"],     // ImmoScout24: energy class + street
      ["C Prenzlauer Berg", "Prenzlauer Berg"],          // ImmoScout24: energy class
      ["C Flanaganstr. 27, Dahlem", "Dahlem"],
      ["Prenzlauer Berg", "Prenzlauer Berg"],
      ["A+ Kreuzberg", "Kreuzberg"],                     // Immowelt: A+ class
      ["Geschoss EG/1 Friedrichshain", "Friedrichshain"],// Immowelt: ground floor
      ["Geschoss -2/5 Kreuzberg", "Kreuzberg"],
      ["Geschoss 2/2 C Kreuzberg", "Kreuzberg"],
      ["3. Geschoss Schöneberg", "Schöneberg"],
      ["5 Geschosse Charlottenburg", "Charlottenburg"],
      ["frei ab sofort Charlottenburg", "Charlottenburg"],
      ["Geschoss 3/4, frei ab 01.02.2027 Friedrichshain", "Friedrichshain"],
      ["Charlottenburg-Wilmersdorf", "Charlottenburg-Wilmersdorf"],
    ];
    for (const [raw, want] of cases) expect([raw, cleanCardLocation(raw)]).toEqual([raw, want]);
    expect(cleanCardLocation("")).toBeNull();
    expect(cleanCardLocation(null)).toBeNull();
  });

  test("ingest stores the cleaned district for chrome rows", () => {
    useTempDb();
    const base = fixture("immowelt")[0];
    const chrome = ingestListings([{ ...base, external_id: "loc-1", url: "https://www.immowelt.de/expose/loc-1", district: "A+ Kreuzberg" }], { channel: "chrome", portal: "immowelt" }, cfg);
    expect(chrome.new[0].district).toBe("Kreuzberg");
  });
});
