// prefs.ts — preference filter with an explicit missing-data rule:
// reject only on a field that is present and violates a hard filter. Unknown size, rooms or
// district keeps the row and flags it incomplete. Near misses (inside the configured band on
// rent and/or size, including both at once) are kept in a separate group so an empty result is
// distinguishable from a broken hunt. Swap, furnished/temporary, deal breakers and a wrong
// district or postcode stay hard rejects.
import type { Listing, SearchCriteria } from "./types.ts";
import { matchDistrict } from "./districts.ts";

// Defaults when config.toml sets no band; justification lives next to the values in config.toml.
export const DEFAULT_NEAR_MISS_RENT_PCT = 0.15;
export const DEFAULT_NEAR_MISS_SIZE_PCT = 0.10;

/** Start-of-word match: "Tausch" hits "Tauschwohnung" but not "Heizungsaustausch". */
export function hasTerm(text: string, term: string): boolean {
  const esc = term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-zäöüß])${esc}`, "i").test(text);
}

export interface PrefResult {
  status: "match" | "near_miss" | "reject";
  /** reject: why; near_miss: "near_miss:rent" | "near_miss:size" | "near_miss:rent+size". */
  reason: string | null;
  incomplete: boolean;
}

export function evaluatePrefs(listing: Listing, prefs: SearchCriteria): PrefResult {
  const text = `${listing.title || ""} ${listing.description || ""}`.toLowerCase();
  const reject = (reason: string): PrefResult => ({ status: "reject", reason, incomplete: false });

  for (const breaker of prefs.deal_breakers || []) {
    if (hasTerm(text, breaker)) return reject(`deal_breaker:${breaker}`);
  }
  if (listing.rooms != null && listing.rooms < prefs.min_rooms) return reject("rooms");
  if (prefs.max_rooms != null && listing.rooms != null && listing.rooms > prefs.max_rooms) return reject("rooms");

  const d = matchDistrict(prefs.districts, listing, prefs.postcodes);
  if (d === "mismatch") return reject("district");

  if (listing.description?.trim()) {
    for (const kw of prefs.keywords_required || []) {
      if (!text.includes(kw.toLowerCase())) return reject(`keyword:${kw}`);
    }
  }

  const rentBand = prefs.near_miss_rent_pct ?? DEFAULT_NEAR_MISS_RENT_PCT;
  const sizeBand = prefs.near_miss_size_pct ?? DEFAULT_NEAR_MISS_SIZE_PCT;
  const near: string[] = [];
  const over = (value: number | null | undefined, cap: number | undefined) => {
    if (!value || !cap || value <= cap) return "ok" as const;
    return value <= cap * (1 + rentBand) ? ("near" as const) : ("far" as const);
  };
  const rentWarm = over(listing.warm_rent, prefs.max_warm_rent_eur);
  const rentCold = over(listing.cold_rent, prefs.max_cold_rent_eur);
  if (rentWarm === "far" || rentCold === "far") return reject("rent");
  if (rentWarm === "near" || rentCold === "near") near.push("rent");

  if (listing.sqm != null && listing.sqm < prefs.min_sqm) {
    if (listing.sqm >= prefs.min_sqm * (1 - sizeBand)) near.push("size");
    else return reject("size");
  }

  const incomplete = listing.sqm == null || listing.rooms == null || d === "unknown";
  if (near.length > 0) return { status: "near_miss", reason: `near_miss:${near.join("+")}`, incomplete };
  return { status: "match", reason: null, incomplete };
}
