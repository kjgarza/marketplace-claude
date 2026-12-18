// ids.ts — one canonical external id per listing, shared by parse-listing, assess and ingest.
// Without it the card parser and the detail parser disagreed on Kleinanzeigen ids
// ("2743889912" vs "2743889912-203-3331"), so every listing was stored twice and seen-checks failed.

function pathOf(url: string): string {
  try { return new URL(url).pathname; } catch { return url.split(/[?#]/)[0]; }
}

export function canonicalExternalId(portal: string, url: string, hint?: string | null): string {
  const path = pathOf(url);
  if (portal === "kleinanzeigen") {
    const last = path.split("/").filter(Boolean).pop() ?? "";
    const m = last.match(/^(\d+)/);
    if (m) return m[1];
  }
  if (portal === "immoscout24") {
    const m = path.match(/\/expose\/(\d+)/);
    if (m) return m[1];
  }
  // Immowelt: /expose/<uuid or short id>.
  if (portal === "immowelt") {
    const m = path.match(/\/expose\/([^/]+)/);
    if (m) return m[1].toLowerCase();
  }
  // Municipal companies: the slug that names the flat in the detail path (the host is fixed per portal).
  if (portal === "degewo" || portal === "wbm" || portal === "gesobau") {
    const marker = portal === "gesobau" ? "detailseite" : "details";
    const segs = path.split("/").filter(Boolean);
    const at = segs.indexOf(marker);
    const slug = at >= 0 ? segs[at + 1] : undefined;
    if (slug) return slug.toLowerCase();
  }
  // Portals whose cards carry their own id (inberlinwohnen item id) keep it.
  if (hint && hint.trim()) return hint.trim();
  const slug = path.replace(/^\/+|\/+$/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug || url;
}
