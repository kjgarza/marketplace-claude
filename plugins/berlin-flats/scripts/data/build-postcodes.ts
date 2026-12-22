#!/usr/bin/env bun
// build-postcodes.ts — one-off tool that regenerates scripts/data/berlin-postcodes.json. Not run by tests.
//
// Source: "Postleitzahlen", Berlin geodata infrastructure (gdi.berlin.de, record
// e866ac77-5d1b-33a4-b8e9-b1d20692a72b), CC BY 3.0 DE. WFS download (EPSG:4326 GeoJSON, 193 features):
//   https://gdi.berlin.de/services/wfs/postleitzahlen?service=WFS&version=2.0.0&request=GetFeature&typeNames=postleitzahlen:postleitzahlen&outputFormat=application/json&srsName=EPSG:4326
// Usage:
//   curl -sS "<url above>" -o /tmp/plz-official.geojson
//   bun scripts/data/build-postcodes.ts /tmp/plz-official.geojson [out.json]
//
// Per postcode: take the largest polygon's outer ring (islands and holes are dropped), simplify it with
// Douglas-Peucker, store [lat, lng] rounded to 5 decimals (about 1 m, ImmoScout24's own polyline precision).
// The ring is split at its middle vertex and each half simplified on its own, because Douglas-Peucker on a
// closed ring (first point = last point) has no usable baseline; the closing point is then dropped (open ring).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 0.001 degrees is about 70-110 m in Berlin: the same tolerance the saved ImmoScout24 alert's shape was
// reproduced with (recon is24-shape), and it keeps a 23-postcode shape well under URL length limits.
const TOLERANCE_DEG = 0.001;
// 5 decimals = the 1e-5 precision of the Google polyline format the shape parameter uses.
const DECIMALS = 1e5;

type Pt = [number, number]; // [lng, lat] as in GeoJSON

function douglasPeucker(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1e-12; // guards a zero-length baseline
  let dmax = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
    if (d > dmax) { dmax = d; idx = i; }
  }
  if (dmax <= eps) return [a, b];
  return [...douglasPeucker(pts.slice(0, idx + 1), eps).slice(0, -1), ...douglasPeucker(pts.slice(idx), eps)];
}

export function simplifyRing(ring: Pt[], eps = TOLERANCE_DEG): [number, number][] {
  const m = Math.floor(ring.length / 2);
  const simp = [...douglasPeucker(ring.slice(0, m + 1), eps).slice(0, -1), ...douglasPeucker(ring.slice(m), eps).slice(0, -1)];
  return simp.map(([lng, lat]) => [Math.round(lat * DECIMALS) / DECIMALS, Math.round(lng * DECIMALS) / DECIMALS]);
}

if (import.meta.main) {
  const [src, out = join(dirname(fileURLToPath(import.meta.url)), "berlin-postcodes.json")] = process.argv.slice(2);
  if (!src) { console.error("usage: bun build-postcodes.ts <plz.geojson> [out.json]"); process.exit(1); }
  const gj = JSON.parse(readFileSync(src, "utf8"));
  const res: Record<string, [number, number][]> = {};
  for (const f of gj.features) {
    const plz = String(f.properties.plz);
    const polys: Pt[][][] = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    const ring = polys.map((p) => p[0]).sort((x, y) => y.length - x.length)[0];
    res[plz] = simplifyRing(ring);
  }
  const sorted = Object.fromEntries(Object.entries(res).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(out, JSON.stringify(sorted) + "\n");
  console.log(`${out}: ${Object.keys(sorted).length} postcodes`);
}
