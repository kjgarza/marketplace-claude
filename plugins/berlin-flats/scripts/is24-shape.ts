// is24-shape.ts — ImmoScout24 "drawn area" search URL from config postcodes (issue #66, mirror tier).
//
// Format (recon/alerts/2026-12-18/notes.md, P4b/P4c; verified live):
//   /Suche/shape/wohnung-mieten?shape=<value>&numberofrooms=3.0-&price=-2300.0&livingspace=81.0-&pricetype=rentpermonth
// <value> = base64 of Google-encoded polylines (precision 1e-5, lat/lng order, open ring), one per postcode,
// the RAW polylines joined with ";" BEFORE base64; then "+" -> "_", "/" -> "-", "=" -> ".".
// Outlines: scripts/data/berlin-postcodes.json (see data/SOURCES.md for source and licence).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SearchCriteria } from "./types.ts";
import { DEFAULT_NEAR_MISS_RENT_PCT, DEFAULT_NEAR_MISS_SIZE_PCT } from "./prefs.ts";

const __dir = dirname(fileURLToPath(import.meta.url));

export type Ring = [number, number][]; // [lat, lng], open ring

let outlines: Record<string, Ring> | undefined;
/** Vendored Berlin postcode outlines, keyed by postcode (loaded once). */
export function postcodeOutlines(): Record<string, Ring> {
  return (outlines ??= JSON.parse(readFileSync(join(__dir, "data", "berlin-postcodes.json"), "utf8")));
}

// Google polyline encoding of one signed delta: zigzag, then 5-bit groups, low first; 0x20 flags "more",
// +63 moves the chunk into printable ASCII (the format's fixed constants).
function encodeValue(v: number): string {
  let n = v < 0 ? ~(v << 1) : v << 1;
  let s = "";
  while (n >= 0x20) { s += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; }
  return s + String.fromCharCode(n + 63);
}

function polyline(ring: Ring): string {
  let out = "", prevLat = 0, prevLng = 0;
  for (const [lat, lng] of ring) {
    const a = Math.round(lat * 1e5), g = Math.round(lng * 1e5); // 1e5 = the format's precision (5 decimals)
    out += encodeValue(a - prevLat) + encodeValue(g - prevLng);
    prevLat = a; prevLng = g;
  }
  return out;
}

/** The `shape` parameter value for several areas (one open [lat, lng] ring each, in the given order). */
export function encodeShape(polygons: Ring[]): string {
  return btoa(polygons.map(polyline).join(";")).replace(/\+/g, "_").replace(/\//g, "-").replace(/=/g, ".");
}

/**
 * Mirror of the user's saved ImmoScout24 alert: one drawn-area search over the config postcodes, in config
 * order, with the alert's filters widened by the near-miss bands like the other URLs (ingest applies the
 * exact limits). Postcodes without a vendored outline are returned as `unmapped` and left out, never guessed.
 * `url` is null when no postcode could be mapped.
 */
export function immoscoutMirrorUrl(search: SearchCriteria, postcodes: string[] = search.postcodes ?? []): { url: string | null; label: string; unmapped: string[] } {
  const data = postcodeOutlines();
  const mapped = postcodes.filter((p) => data[p]);
  const unmapped = postcodes.filter((p) => !data[p]);
  const label = `${mapped.length} postcodes (drawn)`;
  if (!mapped.length) return { url: null, label, unmapped };
  // Parameter order as in the saved alert: shape, numberofrooms, price, livingspace, pricetype.
  const parts = [`shape=${encodeShape(mapped.map((p) => data[p]))}`];
  if (search.min_rooms) parts.push(`numberofrooms=${search.min_rooms.toFixed(1)}-`);
  const rentCap = search.max_cold_rent_eur ?? search.max_warm_rent_eur;
  if (rentCap) parts.push(`price=-${Math.ceil(rentCap * (1 + (search.near_miss_rent_pct ?? DEFAULT_NEAR_MISS_RENT_PCT))).toFixed(1)}`);
  if (search.min_sqm) parts.push(`livingspace=${Math.floor(search.min_sqm * (1 - (search.near_miss_size_pct ?? DEFAULT_NEAR_MISS_SIZE_PCT))).toFixed(1)}-`);
  parts.push("pricetype=rentpermonth");
  return { url: `https://www.immobilienscout24.de/Suche/shape/wohnung-mieten?${parts.join("&")}`, label, unmapped };
}
