// `string & {}` keeps the known-portal literals (narrowing + autocomplete)
// while still allowing any custom portal string, instead of collapsing to `string`.
export type Portal = "kleinanzeigen" | "immoscout24" | (string & {});

export interface SearchCriteria {
  districts?: string[];
  /** When set, a listing's postcode must be in this list; districts then only reject postcode-less listings. */
  postcodes?: string[];
  max_warm_rent_eur: number;
  max_cold_rent_eur?: number;
  min_rooms: number;
  /** Optional ceiling; omit it to accept any room count. */
  max_rooms?: number;
  min_sqm: number;
  /** Near-miss band: fraction over the rent caps still shown as a near miss (default 0.15). */
  near_miss_rent_pct?: number;
  /** Near-miss band: fraction under min_sqm still shown as a near miss (default 0.10). */
  near_miss_size_pct?: number;
  keywords_required?: string[];
  /** Preferences, not filters: awarded as fit-score bonus. */
  nice_to_have?: string[];
  deal_breakers?: string[];
}

export interface PluginConfig {
  profile: {
    name: string;
    [key: string]: unknown;
  };
  portals: {
    enabled: string[];
    /** Portals the interactive Chrome hunt sweeps (default: immoscout24, immowelt, inberlinwohnen). */
    browser?: string[];
  };
  search: SearchCriteria;
  /** Optional, read by scripts/status.ts. The rest of the goal is `profile.move_in_*` and `search`. */
  goal?: {
    /** YYYY-MM-DD: when to start contacting landlords in earnest. */
    apply_from?: string;
    /** What may give way, first to last: rent, size, rooms, postcodes. Anything left out stays firm. */
    bend?: string[];
  };
  scam_detection?: {
    threshold_review?: number;
    [key: string]: unknown;
  };
  documents?: Record<string, { path?: string; issued?: string }>;
}

export interface Listing {
  id?: number;
  portal: string;
  external_id?: string;
  url: string;
  title?: string | null;
  description?: string | null;
  cold_rent?: number | null;
  warm_rent?: number | null;
  sqm?: number | null;
  rooms?: number | null;
  district?: string | null;
  postcode?: string | null;
  category?: string | null;
  channel?: string | null;
  completeness?: string | null;
  detail_fetched_at?: string | null;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  posted_at?: string | null;
  /** Search card only: a paid placement (TOP/priority/highlight); never stored. */
  promoted?: boolean;
  fetched_at?: string | null;
  scam_score?: number | null;
  verdict?: string;
  verdict_at?: string | null;
  raw_json?: string | null;
  reject_reason?: string | null;
  /** When the follow-up for the current stage was sent. Cleared when the stage changes. */
  nudged_at?: string | null;
  /** YYYY-MM-DD of the viewing. */
  viewing_at?: string | null;
  /** Message to the landlord, written but not sent. Cleared once sent or when the stage changes. */
  draft?: string | null;
  image_urls?: string[];
  /** Search card from a "Weitere Treffer in angrenzenden Regionen" section: outside the searched area. Not persisted. */
  spillover?: boolean;
}

/** Input to scripts/ingest.ts: one listing as a source (HTTP, Chrome, manual) saw it. */
export interface RawListing {
  portal: string;
  url: string;
  title: string;
  /** Source-native id (e.g. inberlinwohnen item id); canonicalised by ids.ts. */
  external_id?: string | null;
  description?: string | null;
  cold_rent?: number | null;
  warm_rent?: number | null;
  sqm?: number | null;
  rooms?: number | null;
  district?: string | null;
  postcode?: string | null;
  /** Chrome recipes: card sits under a "more results in neighbouring regions" heading; ingest drops it unless its district is configured. */
  spillover?: boolean;
  /** True when the source says a WBS is required. */
  wbs?: boolean | null;
  published_at?: string | null;
  /** Availability as the source words it ("sofort", "01.03.2027"); kept in raw_json, not filtered on. */
  available_from?: string | null;
  /**
   * HTTP sources: true when the row comes from the detail page, false when only card data was
   * available (it is stored incomplete and completed on a later run). Absent for other sources.
   */
  has_detail?: boolean;
}

export interface IngestResult {
  new: Listing[];
  updated: number;
  duplicates: number;
  rejected: Array<{ url?: string; reason: string }>;
}

export interface FitFactor {
  code: string;
  points: number;
  detail: string;
}

export interface FitResult {
  /** 0–100 desirability vs the user's search config. */
  score: number;
  factors: FitFactor[];
}

export interface ScamReason {
  code: string;
  weight: number;
  detail?: string;
}

export interface ScamResult {
  score: number;
  verdict: "ok" | "review" | "block";
  reasons: ScamReason[];
}

export interface ScrapeResult {
  html: string;
  /** 1 = served, 0 = blocked or failed. Kept for the health check. */
  tier: number;
  url: string;
  state: "ok" | "blocked" | "error";
  status: number | null;
  ms: number;
  error?: string;
}

export interface RunRecord {
  id?: number;
  ts?: string;
  portal: string;
  tier: number | null;
  http_ok: number;
  html_length: number | null;
  cards_found: number;
  new_count: number;
  detail_ok: number;
  detail_total: number;
  field_presence: string | null;
  error: string | null;
  channel?: string | null;
  /** ok | empty | blocked | error */
  status?: string | null;
  http_status?: number | null;
  duration_ms?: number | null;
  /** Per-URL funnel of this run (stored in run_urls). */
  urls?: RunUrlRecord[];
}

export interface RunUrlRecord {
  url: string;
  page: number;
  cards: number;
  new: number;
  already_seen: number;
}
