// usage: node plzshape.mjs <tolerance_deg> <plz> [plz...]  -> one IS24 shape value per postcode (ring 0, largest polygon)
import { readFileSync } from "node:fs";
const [tol, ...plzs] = process.argv.slice(2);
const gj = JSON.parse(readFileSync(new URL("./plz.geojson", import.meta.url)) /* download: https://tsb-opendata.s3.eu-central-1.amazonaws.com/plz/plz.geojson (not committed, 2.5 MB) */);
const dp = (pts, eps) => { if (pts.length < 3) return pts; let dmax = 0, idx = 0; const [a, b] = [pts[0], pts[pts.length - 1]];
  for (let i = 1; i < pts.length - 1; i++) { const p = pts[i]; const dx = b[0] - a[0], dy = b[1] - a[1]; const L = Math.hypot(dx, dy) || 1e-12;
    const d = Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / L; if (d > dmax) { dmax = d; idx = i; } }
  return dmax > eps ? [...dp(pts.slice(0, idx + 1), eps).slice(0, -1), ...dp(pts.slice(idx), eps)] : [a, b]; };
const enc1 = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ""; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
const poly = latlng => { let o = "", pa = 0, pg = 0; for (const [la, lg] of latlng) { const a = Math.round(la * 1e5), g = Math.round(lg * 1e5); o += enc1(a - pa) + enc1(g - pg); pa = a; pg = g; } return o; };
const is24 = s => Buffer.from(s).toString("base64").replace(/\+/g, "_").replace(/\//g, "-").replace(/=/g, ".");
for (const plz of plzs) {
  const f = gj.features.find(x => x.properties.plz === plz); if (!f) { console.log(plz, "NOT_FOUND"); continue; }
  const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  const ring = polys.map(p => p[0]).sort((x, y) => y.length - x.length)[0];
  const m = Math.floor(ring.length / 2); const simp = [...dp(ring.slice(0, m + 1), Number(tol)).slice(0, -1), ...dp(ring.slice(m), Number(tol)).slice(0, -1)]; // open ring, as IS24 draws it
  const latlng = simp.map(([lng, lat]) => [lat, lng]);
  console.log(JSON.stringify({ plz, parts: polys.length, raw: ring.length, pts: latlng.length, shape: is24(poly(latlng)) }));
}
