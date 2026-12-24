import { Database } from "bun:sqlite";
import { existsSync, copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Listing, PluginConfig, RunRecord } from "./types.ts";
import { loadConfig, resolveStateDir } from "./config.ts";
export { resolveStateDir };
import { evaluatePrefs } from "./prefs.ts";
import { canonicalExternalId } from "./ids.ts";

const __dir = dirname(fileURLToPath(import.meta.url));
const LEGACY_DB_PATH = join(__dir, '../state.db');
type SqliteDb = Database;

/**
 * One-time migration off the versioned-plugin-cache path: if the new state
 * dir has no DB yet but a legacy in-plugin-directory DB exists, copy it over.
 * Never overwrites an existing new-path DB.
 */
export function migrateLegacyStateIfNeeded(legacyPath: string, stateDir: string): string {
  mkdirSync(stateDir, { recursive: true });
  const newPath = join(stateDir, 'state.db');
  if (!existsSync(newPath) && existsSync(legacyPath)) {
    copyFileSync(legacyPath, newPath);
  }
  return newPath;
}

function resolveDbPath(): string {
  return migrateLegacyStateIfNeeded(LEGACY_DB_PATH, resolveStateDir());
}

function assertIdentifier(value: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`Invalid SQLite identifier: ${value}`);
  }
}

// Column types are interpolated into ALTER TABLE, so constrain them to a known
// allowlist rather than trusting the caller-supplied string (no SQL injection).
const ALLOWED_COLUMN_TYPES = new Set(['TEXT', 'INTEGER', 'REAL', 'BLOB', 'NUMERIC']);
function assertColumnType(type: string): void {
  if (!ALLOWED_COLUMN_TYPES.has(type.toUpperCase())) {
    throw new Error(`Invalid SQLite column type: ${type}`);
  }
}

/**
 * Ensure a column exists in a table. Uses PRAGMA table_info to check first,
 * then ALTER TABLE if missing. Safe to call on existing databases (migration helper).
 */
export function ensureColumn(db: SqliteDb, table: string, col: string, type: string): void {
  assertIdentifier(table);
  assertIdentifier(col);
  assertColumnType(type);
  const cols = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const exists = cols.some((c) => c.name === col);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }
}

let _db: SqliteDb | undefined;
let _dbPath: string | undefined;

export function getDb(dbPath = resolveDbPath()): SqliteDb {
  if (_db) return _db;
  _dbPath = dbPath;
  _db = new Database(dbPath);
  _db.exec(`
    CREATE TABLE IF NOT EXISTS listings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      portal       TEXT NOT NULL,
      external_id  TEXT NOT NULL,
      url          TEXT NOT NULL,
      title        TEXT,
      cold_rent    REAL,
      warm_rent    REAL,
      sqm          REAL,
      rooms        REAL,
      district     TEXT,
      posted_at    TEXT,
      fetched_at   TEXT DEFAULT (datetime('now')),
      scam_score   REAL,
      verdict      TEXT DEFAULT 'pending',
      raw_json     TEXT,
      reject_reason TEXT,
      UNIQUE(portal, external_id)
    );
    CREATE TABLE IF NOT EXISTS events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      ts         TEXT DEFAULT (datetime('now')),
      event_type TEXT,
      payload    TEXT
    );
    CREATE TABLE IF NOT EXISTS runs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      ts            TEXT DEFAULT (datetime('now')),
      portal        TEXT NOT NULL,
      tier          INTEGER,
      http_ok       INTEGER NOT NULL,
      html_length   INTEGER,
      cards_found   INTEGER NOT NULL,
      new_count     INTEGER NOT NULL,
      detail_ok     INTEGER NOT NULL,
      detail_total  INTEGER NOT NULL,
      field_presence TEXT,
      error         TEXT
    );
    CREATE TABLE IF NOT EXISTS run_urls (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id       INTEGER NOT NULL,
      url          TEXT NOT NULL,
      page         INTEGER NOT NULL,
      cards        INTEGER NOT NULL,
      new          INTEGER NOT NULL,
      already_seen INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_run_urls_run ON run_urls(run_id);
  `);
  // Migration: ensure reject_reason exists for databases created before this column was added
  ensureColumn(_db, 'listings', 'reject_reason', 'TEXT');
  // Migration: verdict_at timestamps pipeline state changes (contacted/viewing/applied/…)
  ensureColumn(_db, 'listings', 'verdict_at', 'TEXT');
  for (const col of ['postcode', 'channel', 'category', 'first_seen_at', 'last_seen_at', 'completeness', 'detail_fetched_at', 'nudged_at', 'viewing_at', 'draft']) {
    ensureColumn(_db, 'listings', col, 'TEXT');
  }
  ensureColumn(_db, 'runs', 'channel', 'TEXT');
  ensureColumn(_db, 'runs', 'status', 'TEXT');
  ensureColumn(_db, 'runs', 'http_status', 'INTEGER');
  ensureColumn(_db, 'runs', 'duration_ms', 'INTEGER');
  _db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
  migrateCanonicalIds(_db);
  return _db;
}

/**
 * Rewrite Kleinanzeigen external ids to the canonical form (leading digits of the last path
 * segment) and collapse the duplicates the old card/detail id mismatch created. The row with
 * a non-pending verdict wins, else the first. Idempotent.
 */
export function migrateCanonicalIds(db: SqliteDb): void {
  const rows = db.query("SELECT id, external_id, url, verdict FROM listings WHERE portal='kleinanzeigen'")
    .all() as Array<{ id: number; external_id: string; url: string; verdict: string }>;
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const canon = canonicalExternalId('kleinanzeigen', r.url, r.external_id);
    groups.set(canon, [...(groups.get(canon) ?? []), r]);
  }
  for (const [canon, group] of groups) {
    if (group.length === 1 && group[0].external_id === canon) continue;
    const keep = group.find((r) => r.verdict !== 'pending') ?? group[0];
    for (const r of group) {
      if (r.id !== keep.id) db.query('DELETE FROM listings WHERE id=$id').run({ $id: r.id });
    }
    db.query('UPDATE listings SET external_id=$e WHERE id=$id').run({ $e: canon, $id: keep.id });
  }
}

export function resetDbForTests(): void {
  _db?.close();
  _db = undefined;
  _dbPath = undefined;
}

export function upsertListing(listing: Listing): void {
  // external_id is optional on Listing (it's populated incrementally while
  // scraping) but NOT NULL in the schema and half the UNIQUE key. Fail fast
  // with a clear message instead of a cryptic SQLite constraint error.
  if (!listing.external_id) {
    throw new Error(`upsertListing requires external_id (portal=${listing.portal}, url=${listing.url})`);
  }
  const db = getDb();
  const stmt = db.query(`
    INSERT INTO listings (portal, external_id, url, title, cold_rent, warm_rent,
      sqm, rooms, district, posted_at, scam_score, verdict, raw_json)
    VALUES ($portal, $external_id, $url, $title, $cold_rent, $warm_rent,
      $sqm, $rooms, $district, $posted_at, $scam_score, $verdict, $raw_json)
    ON CONFLICT(portal, external_id) DO UPDATE SET
      warm_rent  = COALESCE(excluded.warm_rent, listings.warm_rent),
      fetched_at = datetime('now')
  `);
  stmt.run({
    $portal: listing.portal,
    $external_id: listing.external_id,
    $url: listing.url,
    $title: listing.title ?? null,
    $cold_rent: listing.cold_rent ?? null,
    $warm_rent: listing.warm_rent ?? null,
    $sqm: listing.sqm ?? null,
    $rooms: listing.rooms ?? null,
    $district: listing.district ?? null,
    $posted_at: listing.posted_at ?? null,
    $scam_score: listing.scam_score ?? null,
    $verdict: listing.verdict ?? "pending",
    $raw_json: listing.raw_json ?? null,
  } as never);
}

/** Returns true if the listing was newly inserted (did not exist before), false if it was an update. */
export function upsertListingNew(listing: Listing): boolean {
  const wasNew = !isSeen(listing.portal, listing.external_id);
  upsertListing(listing);
  return wasNew;
}

export interface NewListingRow extends Listing { external_id: string }

/** INSERT … ON CONFLICT DO NOTHING. Returns the new row id, or null when it already existed. */
export function insertIfNew(l: NewListingRow, now: string): number | null {
  const row = getDb().query(`
    INSERT INTO listings (portal, external_id, url, title, cold_rent, warm_rent, sqm, rooms,
      district, postcode, posted_at, scam_score, verdict, raw_json, reject_reason, channel,
      category, completeness, detail_fetched_at, first_seen_at, last_seen_at)
    VALUES ($portal, $external_id, $url, $title, $cold_rent, $warm_rent, $sqm, $rooms,
      $district, $postcode, $posted_at, $scam_score, $verdict, $raw_json, $reject_reason, $channel,
      $category, $completeness, $detail_fetched_at, $now, $now)
    ON CONFLICT(portal, external_id) DO NOTHING RETURNING id
  `).get({
    $portal: l.portal, $external_id: l.external_id, $url: l.url, $title: l.title ?? null,
    $cold_rent: l.cold_rent ?? null, $warm_rent: l.warm_rent ?? null, $sqm: l.sqm ?? null,
    $rooms: l.rooms ?? null, $district: l.district ?? null, $postcode: l.postcode ?? null,
    $posted_at: l.posted_at ?? null, $scam_score: l.scam_score ?? null, $verdict: l.verdict ?? 'pending',
    $raw_json: l.raw_json ?? null, $reject_reason: l.reject_reason ?? null, $channel: l.channel ?? null,
    $category: l.category ?? null, $completeness: l.completeness ?? null, $detail_fetched_at: l.detail_fetched_at ?? null, $now: now,
  } as never) as { id: number } | null;
  return row?.id ?? null;
}

const MERGE_FIELDS = ['title', 'cold_rent', 'warm_rent', 'sqm', 'rooms', 'district', 'postcode', 'posted_at'] as const;

/**
 * Fill null fields of an existing row and bump last_seen_at. Never touches verdict,
 * verdict_at, scam_score or reject_reason, so a verdict survives a re-hunt.
 * Returns true when at least one field was filled.
 */
export function mergeNonNull(portal: string, externalId: string, fields: Partial<Listing>, now: string): boolean {
  const db = getDb();
  const existing = db.query('SELECT * FROM listings WHERE portal=$p AND external_id=$e')
    .get({ $p: portal, $e: externalId }) as Record<string, unknown> | null;
  if (!existing) return false;
  const sets: string[] = ['last_seen_at=$now'];
  const params: Record<string, unknown> = { $p: portal, $e: externalId, $now: now };
  const merged: Record<string, unknown> = { ...existing };
  let filled = false;
  for (const f of MERGE_FIELDS) {
    const v = (fields as Record<string, unknown>)[f];
    const empty = existing[f] === null || existing[f] === undefined || existing[f] === '';
    if (empty && v !== null && v !== undefined && v !== '') {
      sets.push(`${f}=$${f}`);
      params[`$${f}`] = v;
      merged[f] = v;
      filled = true;
    }
  }
  if (filled) {
    sets.push('completeness=$completeness');
    params.$completeness = merged.sqm == null || merged.rooms == null ? 'incomplete' : 'complete';
  }
  db.query(`UPDATE listings SET ${sets.join(', ')} WHERE portal=$p AND external_id=$e`).run(params as never);
  return filled;
}

/** Record that the detail page was read and keep its full description for later re-evaluation. */
export function markDetailFetched(portal: string, externalId: string, description: string | null | undefined, now: string, extra: Record<string, unknown> = {}): void {
  const db = getDb();
  const row = db.query('SELECT raw_json FROM listings WHERE portal=$p AND external_id=$e').get({ $p: portal, $e: externalId }) as { raw_json: string | null } | null;
  if (!row) return;
  let raw: Record<string, unknown> = {};
  try { raw = row.raw_json ? JSON.parse(row.raw_json) : {}; } catch { raw = {}; }
  if (description?.trim()) raw.description = description;
  for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined && v !== '') raw[k] = v;
  db.query('UPDATE listings SET detail_fetched_at=$now, raw_json=$raw WHERE portal=$p AND external_id=$e')
    .run({ $now: now, $raw: JSON.stringify(raw), $p: portal, $e: externalId });
}

/**
 * Seen listings that still wait for their detail page: stored from card data (incomplete), not
 * yet judged by the user or filtered. Newest first.
 */
export function listDetailCandidates(portal: string, limit: number): Array<{ external_id: string; url: string }> {
  return getDb().query(
    `SELECT external_id, url FROM listings
      WHERE portal=$portal AND verdict='pending' AND completeness='incomplete' AND detail_fetched_at IS NULL
      ORDER BY first_seen_at DESC, id DESC LIMIT $limit`
  ).all({ $portal: portal, $limit: limit }) as Array<{ external_id: string; url: string }>;
}

/** The ad is gone (404/410): stop asking for its detail page. Only a system `pending` row changes. */
export function markGone(portal: string, externalId: string): void {
  getDb().query("UPDATE listings SET verdict='filtered', reject_reason='gone' WHERE portal=$p AND external_id=$e AND verdict='pending' AND verdict_at IS NULL")
    .run({ $p: portal, $e: externalId });
}

export function isSeen(portal: string, externalId?: string): boolean {
  if (!externalId) return false;
  const db = getDb();
  const row = db.query(
    'SELECT 1 AS found FROM listings WHERE portal=$portal AND external_id=$external_id'
  ).get({ $portal: portal, $external_id: externalId });
  return !!row;
}

export function getQueue(verdict = 'pending'): Listing[] {
  return getDb().query(
    'SELECT * FROM listings WHERE verdict=$verdict ORDER BY fetched_at DESC'
  ).all({ $verdict: verdict }) as Listing[];
}

// Count listings that satisfy the DOD pass condition (see DOD.md): pending,
// in a target Berlin district, within the rent ceiling, and a real listing URL.
export function countQualifying(cfg: PluginConfig = loadConfig()): number {
  const rows = getDb().query(
    `SELECT * FROM listings WHERE verdict = 'pending' AND reject_reason IS NULL
       AND (url LIKE '%/s-anzeige/%' OR url LIKE '%/expose/%' OR portal NOT IN ('kleinanzeigen', 'immoscout24'))`
  ).all() as Listing[];
  return rows.filter((r) => evaluatePrefs(r, cfg.search).status === 'match').length;
}

/** A new stage starts clean: the old draft and nudge belong to the stage before. */
export function setVerdict(id: number, verdict: string, reason: string | null = null, viewingAt: string | null = null): void {
  const db = getDb();
  db.query(
    `UPDATE listings SET verdict=$verdict, reject_reason=$reason, verdict_at=datetime('now'),
       viewing_at=$viewing, nudged_at=NULL, draft=NULL WHERE id=$id`
  ).run({ $verdict: verdict, $reason: reason, $viewing: viewingAt, $id: id });
  db.query('INSERT INTO events (event_type, payload) VALUES ($type, $payload)').run({
    $type: 'verdict',
    $payload: JSON.stringify({ id, verdict, reason }),
  });
}

export function getListing(id: number): Listing | null {
  return getDb().query('SELECT * FROM listings WHERE id=$id').get({ $id: id }) as Listing | null;
}

// Far above any real message; stops a wrong file from landing in the database.
const MAX_DRAFT_CHARS = 5000;

export function saveDraft(id: number, text: string): void {
  const draft = text.trim();
  if (draft.length > MAX_DRAFT_CHARS) throw new Error(`draft is longer than ${MAX_DRAFT_CHARS} characters`);
  getDb().query('UPDATE listings SET draft=$draft WHERE id=$id').run({ $draft: draft || null, $id: id });
}

/** The user sent the message for the current stage. A first message moves the flat to `contacted`. */
export function recordSent(id: number): 'contacted' | 'nudged' {
  const verdict = getListing(id)?.verdict;
  if (verdict === 'viewing' || verdict === 'offer') throw new Error(`no message is expected at stage ${verdict}`);
  if (verdict !== 'contacted' && verdict !== 'applied') {
    setVerdict(id, 'contacted');
    return 'contacted';
  }
  const db = getDb();
  db.query("UPDATE listings SET nudged_at=datetime('now'), draft=NULL WHERE id=$id").run({ $id: id });
  db.query('INSERT INTO events (event_type, payload) VALUES ($type, $payload)').run({ $type: 'nudged', $payload: JSON.stringify({ id }) });
  return 'nudged';
}

export interface StageSnapshot {
  verdict: string; reject_reason: string | null; verdict_at: string | null;
  nudged_at: string | null; viewing_at: string | null; draft: string | null;
}

export const stageOf = (l: Listing): StageSnapshot => ({
  verdict: l.verdict ?? 'pending', reject_reason: l.reject_reason ?? null, verdict_at: l.verdict_at ?? null,
  nudged_at: l.nudged_at ?? null, viewing_at: l.viewing_at ?? null, draft: l.draft ?? null,
});

/** Undo: put the stage back exactly as it was. */
export function restoreVerdict(id: number, before: StageSnapshot): void {
  const db = getDb();
  db.query(`UPDATE listings SET verdict=$verdict, reject_reason=$reason, verdict_at=$at,
      nudged_at=$nudged, viewing_at=$viewing, draft=$draft WHERE id=$id`)
    .run({
      $verdict: before.verdict, $reason: before.reject_reason, $at: before.verdict_at,
      $nudged: before.nudged_at, $viewing: before.viewing_at, $draft: before.draft, $id: id,
    });
  db.query('INSERT INTO events (event_type, payload) VALUES ($type, $payload)').run({
    $type: 'verdict_undo',
    $payload: JSON.stringify({ id, verdict: before.verdict }),
  });
}

export function getByVerdicts(verdicts: string[]): Listing[] {
  if (verdicts.length === 0) return [];
  const placeholders = verdicts.map((_, i) => `$v${i}`).join(', ');
  const params: Record<string, string> = {};
  verdicts.forEach((v, i) => { params[`$v${i}`] = v; });
  return getDb().query(
    `SELECT * FROM listings WHERE verdict IN (${placeholders}) ORDER BY verdict_at DESC, fetched_at DESC`
  ).all(params) as Listing[];
}

export function recordRun(run: RunRecord): number {
  const db = getDb();
  const res = db.query(`
    INSERT INTO runs (portal, tier, http_ok, html_length, cards_found, new_count,
      detail_ok, detail_total, field_presence, error, channel, status, http_status, duration_ms)
    VALUES ($portal, $tier, $http_ok, $html_length, $cards_found, $new_count,
      $detail_ok, $detail_total, $field_presence, $error, $channel, $status, $http_status, $duration_ms)
  `).run({
    $portal: run.portal,
    $tier: run.tier,
    $http_ok: run.http_ok,
    $html_length: run.html_length,
    $cards_found: run.cards_found,
    $new_count: run.new_count,
    $detail_ok: run.detail_ok,
    $detail_total: run.detail_total,
    $field_presence: run.field_presence,
    $error: run.error,
    $channel: run.channel ?? null,
    $status: run.status ?? null,
    $http_status: run.http_status ?? null,
    $duration_ms: run.duration_ms ?? null,
  } as never);
  const runId = Number(res.lastInsertRowid);
  for (const u of run.urls ?? []) {
    db.query('INSERT INTO run_urls (run_id, url, page, cards, new, already_seen) VALUES ($run_id, $url, $page, $cards, $new, $already_seen)')
      .run({ $run_id: runId, $url: u.url, $page: u.page, $cards: u.cards, $new: u.new, $already_seen: u.already_seen } as never);
  }
  return runId;
}

/** Timestamp (UTC) of the latest run for this portal that parsed cards, or null on a fresh database. */
export function getLastSuccessfulRunAt(portal: string): Date | null {
  const row = getDb().query("SELECT ts FROM runs WHERE portal=$portal AND status='ok' ORDER BY id DESC LIMIT 1").get({ $portal: portal } as never) as { ts?: string } | null;
  return row?.ts ? new Date(row.ts.replace(' ', 'T') + 'Z') : null;
}

/** The newest run of every portal, for the board's "last checked" line. */
export function getLatestRuns(): RunRecord[] {
  return getDb().query('SELECT * FROM runs WHERE id IN (SELECT max(id) FROM runs GROUP BY portal) ORDER BY portal').all() as RunRecord[];
}

export function getRunUrls(runId: number): Array<{ url: string; page: number; cards: number; new: number; already_seen: number }> {
  return getDb().query('SELECT url, page, cards, new, already_seen FROM run_urls WHERE run_id=$id ORDER BY id').all({ $id: runId } as never) as never;
}

export function getRecentRuns(portal: string, limit = 5): RunRecord[] {
  return getDb().query(
    'SELECT * FROM runs WHERE portal=$portal ORDER BY id DESC LIMIT $limit'
  ).all({ $portal: portal, $limit: limit }) as RunRecord[];
}
