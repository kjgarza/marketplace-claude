import { describe, expect, test } from "bun:test";
import { testConfig } from "./test-config.ts";
import { buildTieredPlan } from "../browser-plan.ts";
import { encodeShape, immoscoutMirrorUrl, postcodeOutlines, type Ring } from "../is24-shape.ts";

const cfg = testConfig();
const data = postcodeOutlines();

// The postcodes of the user's saved ImmoScout24 alert (19 drawn areas), in config order.
const ALERT_19 = ["10783", "10825", "10827", "10823", "10777", "10963", "10961", "10997", "10999", "10965", "10407", "10247", "10585", "14057", "14059", "10625", "10627", "10587", "10717"];

// Decoder for the shape value: undo the URL-safe base64 mapping, split rings on ";", read polyline deltas.
function decodeShape(shape: string): Ring[] {
  const raw = atob(shape.replace(/_/g, "+").replace(/-/g, "/").replace(/\./g, "="));
  return raw.split(";").map((line) => {
    const vals: number[] = [];
    for (let i = 0; i < line.length; ) {
      let result = 0, shift = 0, b: number;
      do { b = line.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      vals.push(result & 1 ? ~(result >> 1) : result >> 1);
    }
    const ring: Ring = [];
    let lat = 0, lng = 0;
    for (let i = 0; i < vals.length; i += 2) { lat += vals[i]; lng += vals[i + 1]; ring.push([lat / 1e5, lng / 1e5]); }
    return ring;
  });
}

describe("encodeShape", () => {
  test("round-trips the polyline format, including negative deltas", () => {
    const rings: Ring[] = [[[52.5, 13.4], [52.49, 13.41], [52.51, 13.39]], [[-1.5, -2.5], [0, 0]]];
    expect(decodeShape(encodeShape(rings))).toEqual(rings);
  });

  test("uses the URL-safe alphabet: no +, / or =", () => {
    expect(encodeShape(ALERT_19.map((p) => data[p]))).toMatch(/^[A-Za-z0-9_.-]+$/);
  });

  // Vendored data is the official Berlin dataset (Amt für Statistik), not the TSB file the saved alert's
  // shape was reproduced from, so the shape differs from the alert's (1704 chars, 271 points): pin ours.
  test("19-postcode alert shape from the vendored outlines: n=19, pinned length and points", () => {
    const rings = ALERT_19.map((p) => data[p]);
    expect(encodeShape(rings).length).toBe(1724);
    expect(rings.reduce((s, r) => s + r.length, 0)).toBe(274);
  });

  test("decoding returns 19 rings, each starting within ~0.01 degrees of the postcode's first vendored point", () => {
    const rings = decodeShape(encodeShape(ALERT_19.map((p) => data[p])));
    expect(rings).toHaveLength(19);
    rings.forEach((ring, i) => {
      const [lat, lng] = data[ALERT_19[i]][0];
      expect(Math.abs(ring[0][0] - lat)).toBeLessThan(0.01);
      expect(Math.abs(ring[0][1] - lng)).toBeLessThan(0.01);
    });
  });
});

describe("vendored postcode outlines", () => {
  test("every config postcode has points", () => {
    for (const p of cfg.search.postcodes ?? []) expect(data[p]?.length).toBeGreaterThan(3);
  });
  test("points are [lat, lng] inside Berlin, rounded to 5 decimals", () => {
    for (const ring of Object.values(data)) for (const [lat, lng] of ring) {
      expect(lat).toBeGreaterThan(52.3); expect(lat).toBeLessThan(52.7);
      expect(lng).toBeGreaterThan(13.0); expect(lng).toBeLessThan(13.8);
      expect(Math.round(lat * 1e5) / 1e5).toBe(lat);
    }
  });
});

describe("immoscoutMirrorUrl", () => {
  const m = immoscoutMirrorUrl(cfg.search);
  const q = m.url!.split("?")[1];

  test("config postcodes in config order, one drawn-area URL", () => {
    expect(m.unmapped).toEqual([]);
    expect(m.label).toBe(`${cfg.search.postcodes!.length} postcodes (drawn)`);
    expect(m.url!.startsWith("https://www.immobilienscout24.de/Suche/shape/wohnung-mieten?shape=")).toBe(true);
    const shape = q.split("&")[0].replace("shape=", "");
    const rings = decodeShape(shape);
    expect(rings).toHaveLength(cfg.search.postcodes!.length);
    expect(shape).toBe(encodeShape(cfg.search.postcodes!.map((p) => data[p])));
  });

  test("filters and parameter order mirror the saved alert (3.0-, -2300.0, 81.0-)", () => {
    expect(q.split("&").slice(1)).toEqual(["numberofrooms=3.0-", "price=-2300.0", "livingspace=81.0-", "pricetype=rentpermonth"]);
  });

  test("an unknown postcode is reported as unmapped and left out", () => {
    const r = immoscoutMirrorUrl(cfg.search, ["10963", "99999", "10783"]);
    expect(r.unmapped).toEqual(["99999"]);
    expect(r.label).toBe("2 postcodes (drawn)");
    expect(decodeShape(r.url!.split("shape=")[1].split("&")[0])).toHaveLength(2);
  });

  test("no mappable postcode: no URL", () => {
    expect(immoscoutMirrorUrl(cfg.search, ["99999"])).toEqual({ url: null, label: "0 postcodes (drawn)", unmapped: ["99999"] });
  });
});

describe("tiered plan for ImmoScout24", () => {
  test("saved, mirror, built, with one mirror entry", () => {
    const is = buildTieredPlan(cfg, ["immoscout24"])[0];
    expect(is.tiers.map((t) => t.tier)).toEqual(["saved", "mirror", "built"]);
    const mirror = is.tiers[1];
    expect(mirror.tier === "mirror" && mirror.entries).toHaveLength(1);
    expect(is.unmapped_postcodes).toBeUndefined();
  });
});
