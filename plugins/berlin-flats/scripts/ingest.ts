#!/usr/bin/env bun
// ingest.ts — the one path every source (HTTP, Chrome, manual) uses to put listings in the DB.
//
// Usage:
//   bun scripts/ingest.ts --channel chrome --portal immoscout24 --file <path.json>
//   bun scripts/ingest.ts --channel manual --portal kleinanzeigen --stdin
// Output: the IngestResult as JSON.
import { readFileSync } from "node:fs";
import type { IngestResult, Listing, PluginConfig, RawListing } from "./types.ts";
import { canonicalExternalId } from "./ids.ts";
import { categoryOptions, classifyCategory, detectWbs, extractFromText } from "./extract.ts";
import { cleanDistrict, extractAddressPostcode, extractPostcode, normalizePostcode } from "./districts.ts";
import { evaluatePrefs } from "./prefs.ts";
import { scamScore } from "./scam-score.ts";
import { getDb, insertIfNew, markDetailFetched, mergeNonNull } from "./db.ts";

export type Channel = "http" | "chrome" | "manual";

// Hosts a listing URL may point to, per portal. inberlinwohnen cards deep-link to the
// municipal companies. Unknown portals are rejected, except "manual" (any https host).
const HOST_ALLOWLIST: Record<string, string[]> = {
  kleinanzeigen: ["kleinanzeigen.de"],
  immoscout24: ["immobilienscout24.de"],
  immowelt: ["immowelt.de"],
  inberlinwohnen: ["inberlinwohnen.de", "gewobag.de", "degewo.de", "howoge.de", "stadtundland.de", "gesobau.de", "wbm.de", "berlinovo.de"],
  degewo: ["degewo.de"],
  gesobau: ["gesobau.de"],
  wbm: ["wbm.de"],
};

function hostAllowed(portal: string, url: string): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  if (portal === "manual") return true;
  const allowed = HOST_ALLOWLIST[portal];
  if (!allowed) return false;
  return allowed.some((h) => host === h || host.endsWith(`.${h}`));
}

const NUMERIC_FIELDS = ["cold_rent", "warm_rent", "sqm", "rooms"] as const;

function validate(r: RawListing, portal: string): string | null {
  if (!r || typeof r !== "object") return "not an object";
  if (!r.url || !String(r.url).trim()) return "empty url";
  if (!r.title || !String(r.title).trim()) return "empty title";
  if (!hostAllowed(portal, r.url)) return `host not allowed for portal ${portal}`;
  for (const f of NUMERIC_FIELDS) {
    const v = r[f];
    if (v !== null && v !== undefined && (typeof v !== "number" || !Number.isFinite(v))) return `non-numeric ${f}`;
  }
  return null;
}

interface Judgement { verdict: string; reject_reason: string | null; incomplete: boolean }

/** Verdict for a row from what is known now: category, WBS, then the preference filter. */
function judge(listing: Listing, category: string, r: RawListing, base: string, cfg: PluginConfig): Judgement {
  const wbs = (r.wbs ?? detectWbs(r.title, r.description)) && cfg.profile.wbs !== true;
  let verdict = base;
  let reject_reason: string | null = null;
  let incomplete = listing.sqm == null || listing.rooms == null;
  if (category !== "flat") {
    verdict = "filtered";
    reject_reason = category;
  } else if (wbs) {
    verdict = "filtered";
    reject_reason = "wbs_required";
  } else {
    const prefs = evaluatePrefs(listing, cfg.search);
    incomplete = prefs.incomplete;
    if (prefs.status === "reject" && verdict !== "block") {
      verdict = "filtered";
      reject_reason = prefs.reason;
    } else if (prefs.status === "near_miss" && verdict !== "block") {
      reject_reason = prefs.reason;
    }
  }
  return { verdict, reject_reason, incomplete };
}

/**
 * After the detail page arrives for a card-only row, judge it again on the full text. Only a
 * system `pending` row with no user verdict is touched; filtered rows stay filtered and a
 * user's verdict is never changed.
 */
function reevaluate(portal: string, externalId: string, r: RawListing, cfg: PluginConfig): void {
  const db = getDb();
  const row = db.query("SELECT * FROM listings WHERE portal=$p AND external_id=$e").get({ $p: portal, $e: externalId }) as Listing | null;
  if (!row || row.verdict !== "pending" || row.verdict_at) return;
  const listing: Listing = { ...row, description: r.description ?? null, title: row.title ?? r.title };
  const category = classifyCategory(listing.title, r.description, categoryOptions(cfg.profile));
  const j = judge(listing, category, r, "pending", cfg);
  db.query("UPDATE listings SET verdict=$v, reject_reason=$reason, category=$c, completeness=$comp WHERE id=$id")
    .run({ $v: j.verdict, $reason: j.reject_reason, $c: category, $comp: j.incomplete ? "incomplete" : "complete", $id: row.id } as never);
}

export function ingestListings(
  raw: RawListing[],
  source: { channel: Channel; portal: string },
  cfg: PluginConfig,
  now: Date = new Date(),
): IngestResult {
  getDb();
  const ts = now.toISOString();
  const result: IngestResult = { new: [], updated: 0, duplicates: 0, rejected: [] };

  for (const r of raw) {
    const portal = r?.portal || source.portal;
    const invalid = validate(r, portal);
    if (invalid) {
      result.rejected.push({ url: r?.url, reason: invalid });
      continue;
    }

    const external_id = canonicalExternalId(portal, r.url, r.external_id);
    const text = extractFromText(r.title, r.description);
    const postcode = normalizePostcode(r.postcode) ?? extractPostcode(r.district) ?? extractAddressPostcode(r.title) ?? extractAddressPostcode(r.description);
    const fields: Partial<Listing> = {
      title: r.title.trim(),
      cold_rent: r.cold_rent ?? null,
      warm_rent: r.warm_rent ?? null,
      sqm: r.sqm ?? text.sqm,
      rooms: r.rooms ?? text.rooms,
      district: cleanDistrict(r.district),
      postcode,
      posted_at: r.published_at ?? null,
    };

    const filled = mergeNonNull(portal, external_id, fields, ts);
    const existing = getDb().query("SELECT * FROM listings WHERE portal=$p AND external_id=$e").get({ $p: portal, $e: external_id }) as Record<string, unknown> | null;
    if (existing) {
      const detailed = r.has_detail === true && !existing.detail_fetched_at;
      if (detailed) {
        markDetailFetched(portal, external_id, r.description, ts, { available_from: r.available_from });
        reevaluate(portal, external_id, r, cfg);
      }
      if (filled || detailed) result.updated++;
      else result.duplicates++;
      continue;
    }

    const listing: Listing = { portal, external_id, url: r.url, ...fields, description: r.description ?? null };
    const category = classifyCategory(r.title, r.description, categoryOptions(cfg.profile));
    const scam = scamScore(listing);
    listing.scam_score = scam.score;
    const base = scam.verdict === "block" ? "block" : scam.verdict === "review" ? "review" : "pending";
    const judged = judge(listing, category, r, base, cfg);
    const { verdict, reject_reason } = judged;
    // Card-only rows wait for their detail page, so they are never "complete".
    const incomplete = judged.incomplete || r.has_detail === false;

    const id = insertIfNew({
      ...listing,
      external_id,
      verdict,
      reject_reason,
      channel: source.channel,
      category,
      completeness: incomplete ? "incomplete" : "complete",
      detail_fetched_at: r.has_detail === true ? ts : null,
      raw_json: JSON.stringify({ description: r.description ?? null, source: source.channel, ...(r.available_from ? { available_from: r.available_from } : {}) }),
    }, ts);
    if (id === null) {
      result.duplicates++; // raced with an identical row in the same batch
      continue;
    }
    result.new.push({ ...listing, id, verdict, reject_reason, category, channel: source.channel, completeness: incomplete ? "incomplete" : "complete" });
  }
  return result;
}

function cliArg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? null : v;
}

if (import.meta.main) {
  const { loadConfig } = await import("./config.ts");
  const channel = cliArg("channel") as Channel | null;
  const portal = cliArg("portal");
  const file = cliArg("file");
  if (!channel || !portal || (!file && !process.argv.includes("--stdin"))) {
    console.error("Usage: ingest.ts --channel <http|chrome|manual> --portal <portal> (--file <path.json> | --stdin)");
    process.exit(1);
  }
  const body = file ? readFileSync(file, "utf8") : await Bun.stdin.text();
  const raw = JSON.parse(body) as RawListing[];
  process.stdout.write(JSON.stringify(ingestListings(raw, { channel, portal }, loadConfig()), null, 2) + "\n");
}
