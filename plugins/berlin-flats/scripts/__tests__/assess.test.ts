import { describe, expect, test } from "bun:test";
import { assessListing, deriveExternalId } from "../assess.ts";
import { installTestConfig } from "./test-config.ts";
import { AD_NOLLENDORF, TEST_CONFIG } from "./fixtures/immoscout-fixtures.ts";

const NOW = new Date("2026-07-07T12:00:00Z");

describe("deriveExternalId", () => {
  test("extracts ImmoScout expose id", () => {
    expect(deriveExternalId("https://www.immobilienscout24.de/expose/169077787?referrer=x#/")).toBe("169077787");
  });
  test("extracts Kleinanzeigen s-anzeige id", () => {
    expect(deriveExternalId("https://www.kleinanzeigen.de/s-anzeige/schoene-wohnung/2743889912-203-3331")).toBe("2743889912");
  });
  test("falls back to the full URL when no pattern matches", () => {
    expect(deriveExternalId("https://example.test/flat/1")).toBe("flat-1");
  });
});

describe("assessListing", () => {
  test("bundles fit, scam, and mietspiegel results", () => {
    const a = assessListing(AD_NOLLENDORF, TEST_CONFIG, NOW);
    expect(a.fit.score).toBe(89);
    expect(a.scam.verdict).toBe("ok");
    expect(a.mietspiegel!.district).toBe("Schöneberg");
    expect(a.listing.external_id).toBe("169077787");
  });

  test("derives a missing external_id from the URL", () => {
    const { external_id, ...rest } = AD_NOLLENDORF;
    const a = assessListing(rest, TEST_CONFIG, NOW);
    expect(a.listing.external_id).toBe("169077787");
  });
});

describe("assess.ts --json-file / --stdin", () => {
  const { join } = require("node:path") as typeof import("node:path");
  const { mkdtempSync, writeFileSync, rmSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const script = join(import.meta.dir, "..", "assess.ts");
  const listing = { portal: "immoscout24", url: "https://www.immobilienscout24.de/expose/169077787", title: "Altbau 3 Zimmer", description: "Quote's \"tricky\" $(text)", cold_rent: 1500, warm_rent: 1800, sqm: 95, rooms: 3, district: "Schöneberg" };

  test("reads the listing from a file, so no shell quoting is involved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "berlin-flats-assess-"));
    installTestConfig(dir);
    try {
      const file = join(dir, "listing.json");
      writeFileSync(file, JSON.stringify(listing));
      const proc = Bun.spawn(["bun", script, "--json-file", file], { env: { ...process.env, BERLIN_FLATS_STATE_DIR: dir }, stdout: "pipe", stderr: "pipe" });
      const out = JSON.parse(await new Response(proc.stdout).text());
      await proc.exited;
      expect(out.listing.external_id).toBe("169077787");
      expect(out.fit.score).toBeGreaterThan(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("reads the listing from stdin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "berlin-flats-assess-"));
    installTestConfig(dir);
    try {
      const proc = Bun.spawn(["bun", script, "--stdin"], { env: { ...process.env, BERLIN_FLATS_STATE_DIR: dir }, stdin: new Blob([JSON.stringify(listing)]), stdout: "pipe", stderr: "pipe" });
      const out = JSON.parse(await new Response(proc.stdout).text());
      await proc.exited;
      expect(out.listing.url).toBe(listing.url);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
