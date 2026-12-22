# berlin-flats

A Claude Code plugin for hunting a Berlin rental flat. It collects listings from rental portals,
filters out scams and mismatches, ranks what is left by how well it fits you, tracks each flat
through the application pipeline, and drafts the German messages and document checklist you
need to apply.

Version 0.5.0. This README describes the plugin **as it is today**, including what does not
work. Where it is heading is in [PRFAQ.md](PRFAQ.md). The evidence behind the "status" notes is
in [docs/2026-11-14-probe-evidence.md](docs/2026-11-14-probe-evidence.md).

## Status at a glance (2026-11-14)

| Part | State |
|---|---|
| Scoring, ranking, pipeline tracking, dossier check | Works and is unit-tested (80 tests) |
| Kleinanzeigen fetching | Returns listings, but size and rooms are never extracted and the same ad would be re-notified every run |
| ImmoScout24 fetching | Has never returned a listing (0 cards in 5 of 5 recorded runs) |
| ImmoScout24, Immowelt, inberlinwohnen fetching | Part C (v0.11.0): `/berlin-flats:hunt-browser` reads them in your own Chrome with fixed recipes; plain HTTP is refused |
| degewo, GESOBAU, WBM (municipal housing) fetching | Part B (v0.10.0): plain HTTP with the same identifying client, listed in the footer of every hunt |
| Scheduled background hunting | Not installed on this machine. Last recorded hunt: 2026-08-17 |
| Telegram notifications | Script works; nothing currently triggers it |
| Applying | Drafts text only. Nothing is ever sent for you |

In short: the back half (judge, rank, track, draft) is sound; the front half (get fresh listings
reliably and tell you quickly) is not yet working.

## How it works

```
portals ──fetch──▶ parse ──▶ scam score ──▶ preference filter ──▶ state.db
                                                                     │
        /triage ◀── fit-score ranking ◀──────────────────────────────┤
           │                                                         │
           ├─ accept / reject / contact ──▶ scribe drafts a message  │
           └─ /assess, /prepare-application, /follow-up ◀────────────┘
```

1. **Fetch.** `scripts/hunt.ts` builds a search URL per portal, downloads page 1, and downloads
   the detail page of up to 20 new listings.
2. **Parse.** `scripts/parse-listing.ts` turns HTML into a `Listing` (rent, rooms, size,
   district, description).
3. **Scam score.** `scripts/scam-score.ts` applies rule-based checks (deposit before viewing,
   landlord abroad, WhatsApp-only, implausibly cheap). High scores are blocked; a middle band
   goes to the `scam-judge` agent for a second opinion.
4. **Preference filter.** Listings that break your criteria in `config/config.toml` are marked
   `filtered`.
5. **Store.** Everything lands in SQLite at `~/.claude/berlin-flats/state.db` (override with
   `BERLIN_FLATS_STATE_DIR`), along with per-run telemetry.
6. **Rank.** `scripts/fit-score.ts` scores each surviving listing from 0 to 100 on size, value
   against the Mietspiegel, rent headroom, running costs and freshness, with an explanation per
   factor.
7. **Act.** You review, set a verdict, and move the flat through
   `pending → accepted → contacted → viewing → applied → offer` (or `rejected` / `dead`).

## Commands

| Command | What it does | Uses an LLM? |
|---|---|---|
| `/berlin-flats:init` | Writes your search preferences into `config/config.toml` | Yes |
| `/berlin-flats:hunt` | Runs one hunt across the enabled portals and shows new matches | No (pure Bun) |
| `/berlin-flats:hunt-browser [portal ...] [--details]` | Sweeps ImmoScout24, Immowelt and inberlinwohnen in your Chrome (you present, one tab, read-only recipes) and ingests the cards | No (Chrome tools, no LLM judgement) |
| `/berlin-flats:watch` | Explains continuous monitoring and runs one ad-hoc hunt | No |
| `/berlin-flats:triage` | Walks you through pending listings: accept, reject, snooze or contact | Yes (`scam-judge`) |
| `/berlin-flats:assess <id or url>` | Full report on one flat: fit, scam, Mietspiegel delta, qualitative checks | Yes |
| `/berlin-flats:prepare-application <id>` | Checks your documents are present and fresh, drafts a cover letter | Yes (`scribe`) |
| `/berlin-flats:follow-up` | Reviews contacted/viewing/applied flats and drafts nudges for stale ones | Yes (`scribe`) |

## Agents

| Agent | Model | Role |
|---|---|---|
| `scam-judge` | haiku | Decides ok / review / block when the rule score is inconclusive |
| `scribe` | sonnet | Drafts German inquiry, cover-letter and follow-up messages |
| `scout-recon` | sonnet | Profiles a portal (URL grammar, selectors, bot protection) into `portals/<name>.yaml` |

## Skills

Background knowledge the commands and agents load on demand: `berlin-context` (rental law and
market), `scam-patterns`, `flat-assessment`, `application-dossier`, `message-tone`,
`query-builder`, `portal-profile-schema`, `recon-checklist`.

## Configuration

`config/config.toml` holds four things:

- `[profile]`: your name, move-in window, contract type, Schufa and WBS status, employer. Used
  for message drafts and the application dossier, never for filtering.
- `[search]`: the criteria below.
- `[portals]`: `enabled` lists the portals fetched over plain HTTP; the optional `browser` list narrows the portals `/berlin-flats:hunt-browser` sweeps (default: ImmoScout24, Immowelt, inberlinwohnen).
- `[scam_detection]`, `[contact]`, `[notifications]`: thresholds, message language and tone.

`[search]` fields (all values are yours to set; the file in the repo is one person's example):

| Field | What it does | Default if omitted |
|---|---|---|
| `districts` | District names to search. One Kleinanzeigen search URL per district. | none |
| `postcodes` | When set, a listing's postcode must be in this list; `districts` then only reject listings that carry no postcode. | no postcode filter |
| `min_rooms` / `max_rooms` | Room bounds. `max_rooms` is optional: leave it out to accept any room count. | `min_rooms` required, no max |
| `min_sqm` | Minimum living area. Listings with unknown size are kept and flagged incomplete. | required |
| `max_warm_rent_eur` / `max_cold_rent_eur` | Rent caps. A listing is checked against whichever rent it states. | warm required, cold optional |
| `near_miss_rent_pct` | Fraction over a rent cap that is still shown as a near miss instead of rejected. | `0.15` |
| `near_miss_size_pct` | Fraction under `min_sqm` that is still shown as a near miss. | `0.10` |
| `keywords_required` | Terms that must appear in title or description (skipped when there is no description). | none |
| `nice_to_have` | Terms that add fit-score points; never filter. | none |
| `deal_breakers` | Terms that reject a listing outright. | none |

Illustrative example (not a recommendation): `min_sqm = 80`, `max_warm_rent_eur = 1800`,
`near_miss_rent_pct = 0.15` accepts up to 80 m² at €1,800 warm, and shows a 72 m² flat at €2,000
warm as a near miss (up to €2,070 warm and down to 72 m²).

Two things to know before relying on it:

- **Check it before the first run.** The shipped file holds one person's profile and criteria;
  replace the `[profile]` and `[search]` values with your own.
- **Some keys do nothing.** No script reads `move_in_earliest`, `move_in_latest`,
  `max_concurrent`, `cache_ttl_listing_s`, `auto_send`, `notifications.desktop` or
  `threshold_block`.

Application documents (Schufa, payslips, ID, Mieterselbstauskunft, employer letter,
Mietschuldenfreiheit) are declared in a `[documents]` block that is currently commented out, so
the dossier check reports all six as missing.

## Running it

```bash
cd plugins/berlin-flats
bun install
bun test                         # 80 tests, offline
bun scripts/hunt.ts --json       # one hunt; writes to the state DB
bun scripts/queue.ts pending     # what is waiting for you
bun scripts/queue.ts rank        # the same, ordered by fit score
bun scripts/queue.ts pipeline    # flats you have contacted or applied to
bun scripts/dossier.ts           # are your application documents ready?
```

To experiment without touching your real data, set `BERLIN_FLATS_STATE_DIR` to a scratch
directory first. `hunt.ts` fetches Kleinanzeigen with an identifying client
(`berlin-flats/<version> (personal flat search)`), at least 4 seconds between requests to one
host and at most 10 detail pages per run; the rest are stored from card data and completed on
the next run. There is no reader-proxy fallback: a refusal is recorded as `blocked` in `runs`.

The municipal companies degewo, GESOBAU and WBM use the same client and pacing. Each starts at
one fixed search URL and follows the pagination links the page itself offers (at most 12 pages),
because their filter and page URLs are signed. Cards give rent (warm), size and rooms; up to 10
detail pages per run add cold rent, the WBS flag, availability and the description. A flat that
needs a WBS is stored `filtered` (`wbs_required`) while `profile.wbs = false`, and the Mietspiegel
price-outlier scam rule is skipped for these portals because municipal rents are low by design.
`--portal inberlinwohnen` now reports that it moved to the Chrome hunt.

### Chrome hunt (`/berlin-flats:hunt-browser`)

For the portals that refuse a plain client. Run it while you are at the computer, with the
Claude in Chrome extension allowed on `immobilienscout24.de`, `immowelt.de` and
`inberlinwohnen.de`. It opens one tab of its own, visits one search page per portal and district
(at least 5 seconds apart, URLs built by `scripts/browser-plan.ts` from your `[search]` settings),
and runs a fixed recipe from `scripts/browser-recipes/<portal>.js` that only reads the page. Rows
go through the same `scripts/ingest.ts` as every other source, so the same filters, near-miss band
and de-duplication apply; a second run yields 0 new. It never logs in, clicks or types, and stops a
portal that shows a bot check, CAPTCHA or login wall (the footer says so). The Chrome tools
`computer`, `form_input` and `file_upload` are not allowed in the command.

- Immowelt pages use its `/classified-search` URL with the configured rent cap, minimum size and
  rooms (rent and size widened by the near-miss bands), newest first. Ingest applies the exact limits.
- inberlinwohnen has no district filter in its URL: one city-wide page, newest first. `?page=2`
  works, but the hunt reads page 1 only.
- `--details` opens up to 5 of the highest ranked `incomplete` listings to read size and rooms
  from the detail page.

The scheduled job lives outside the plugin, in `automation/jobs/berlin-flats-hunt.sh` at the
repo root. It runs a hunt and sends new matches to Telegram. It is not installed, and its
install script and plugin path lookup both need fixing before it can run.

## Known problems

Ordered by how much they hurt.

1. **Three of four big portals refuse scripted requests.** ImmoScout24, Immowelt and
   inberlinwohnen block a plain HTTP client. The scraper responds by sending a Chrome user
   agent and, when blocked, falling back to a third-party reader proxy. The proxy fallback is
   the kind of workaround the owner's own rules exclude for sites that block automated access;
   the review team also recommends dropping the browser user agent.
2. **Duplicate notifications.** Kleinanzeigen ads get two different IDs (search card versus
   detail page), so "already seen" never matches.
3. **Your verdicts can be overwritten.** Re-fetching a listing resets it to pending.
4. **Blocked pages look like perfect matches.** A CAPTCHA page parses to empty fields, and empty
   fields pass every filter.
5. **Noise.** About 82% of fetched Kleinanzeigen results are swap ads, furnished or temporary
   lets, or wanted-ads. Nothing filters these as categories.
6. **Size and rooms are missing on Kleinanzeigen cards**, so `min_sqm` does nothing until the detail page is read and fit
   scores bunch together.
7. **Failures are silent.** A dead portal, a crashed run or a failed Telegram send produces no
   alert, and nothing records what you were notified about.
8. **No speed measurement.** The plugin does not record when a listing was published, first
   seen, or notified.
9. **Applying is designed for after a viewing.** `/prepare-application` cannot pick a fresh
   listing, and message drafts hard-code a move-in date.

## What it will not do

- Send a message, submit a form or upload a document on your behalf. Drafts are text for you to
  send.
- Create accounts or sign up for alerts.
- Solve CAPTCHAs.

## Layout

```
.claude-plugin/plugin.json   manifest
commands/                    slash commands
agents/                      scam-judge, scribe, scout-recon
skills/                      background knowledge
scripts/                     Bun/TypeScript pipeline and tests
portals/                     per-portal profiles (URL grammar, selectors, baselines)
recon/                       raw notes from portal profiling
config/config.toml           your preferences
docs/                        probe evidence and design notes
DOD.md                       definition of done (outdated; see PRFAQ)
PLAN.md, TS_BUN_MIGRATION_PLAN.md   historical planning docs; do not match the code
```

## Data sources and credits

Berlin postcode outlines (`scripts/data/berlin-postcodes.json`, simplified): Amt für Statistik Berlin-Brandenburg 2026 / Postleitzahlen, [CC BY 3.0 DE](https://creativecommons.org/licenses/by/3.0/de/). Details and changes: `scripts/data/SOURCES.md`.
