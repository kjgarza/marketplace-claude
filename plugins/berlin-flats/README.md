# berlin-flats

A Claude Code plugin for hunting a Berlin rental flat. It collects listings from rental portals,
filters out scams and mismatches, ranks what is left by how well it fits you, tracks each flat
through the application pipeline, and drafts the German messages and document checklist you
need to apply.

This README describes the plugin **as it is today**, including what does not work. Where it is
heading is in [PRFAQ.md](PRFAQ.md).

## Status at a glance

| Part | State |
|---|---|
| Scoring, ranking, pipeline tracking, dossier check | Works, unit-tested |
| Kleinanzeigen, degewo, GESOBAU, WBM | `/berlin-flats:hunt` reads them over plain HTTP |
| ImmoScout24, Immowelt, inberlinwohnen | `/berlin-flats:hunt-browser` reads them in your own Chrome; they refuse plain HTTP |
| Seeing and triaging the flats | `/berlin-flats:triage` opens a local web page |
| Scheduled hunting | A silent job exists in `automation/`; it is not installed (see below) |
| Applying | Drafts text only. Nothing is ever sent for you |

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
4. **Preference filter.** Listings that break the criteria in your settings are marked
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
| `/berlin-flats:init` | Creates or updates your settings, outside the plugin folder | Yes |
| `/berlin-flats:hunt` | Runs one hunt across the enabled portals, then opens the triage board | Yes (`scam-judge`) |
| `/berlin-flats:hunt-browser [portal ...] [--details]` | Sweeps ImmoScout24, Immowelt and inberlinwohnen in your Chrome (you present, one tab, read-only recipes) and ingests the cards | No (Chrome tools, no LLM judgement) |
| `/berlin-flats:triage` | Opens the triage board: accept, reject, snooze or mark contacted | Yes (`scam-judge`) |
| `/berlin-flats:assess <id or url>` | Full report on one flat: fit, scam, Mietspiegel delta, qualitative checks | Yes |
| `/berlin-flats:prepare-application <id>` | Checks your documents are present and fresh, drafts a cover letter | Yes (`scribe`) |
| `/berlin-flats:follow-up [id]` | Writes the missing messages for shortlisted flats, saves them to the board and records what was sent or answered | Yes (`scribe`) |

## Agents

`flat-hunter` runs the whole search: the plain-HTTP hunt, the Chrome sweep and the scam check, then
reports what is ready so the board can be opened. Ask for it by name, or say "find me flats on all
portals", while you are at the computer. Triage, messages and applications stay with you.

`flat-owner` answers a different question: not "search now" but "how is the search going, and what
next?". Its goal is your `config.toml`: be in a flat that meets `[search]` by `move_in_latest`. It
reads `scripts/status.ts`, takes at most one step (it can run the plain-HTTP hunt, never Chrome) and
asks at most one decision. Nothing schedules it.

It runs only the plugin's own commands. When none of them answers its question it says so instead of
writing code, which tells you what to add next. Its memory is `journal.md`, next to your settings:
the open question, what you answered, what it tried and which commands were missing. Counts and flat
details are left out, because the commands give fresh ones.

| Agent | Model | Role |
|---|---|---|
| `flat-owner` | sonnet | Works towards a lease: reads your settings, `status.ts` and its journal, picks one next step, asks at most one decision |
| `scam-judge` | haiku | Decides ok / review / block when the rule score is inconclusive |
| `scribe` | sonnet | Drafts German inquiry, cover-letter and follow-up messages |
| `scout-recon` | sonnet | Profiles a portal (URL grammar, selectors, bot protection) into `portals/<name>.yaml` |

## Skills

Background knowledge the commands and agents load on demand: `berlin-context` (rental law and
market), `scam-patterns`, `flat-assessment`, `application-dossier`, `message-tone`. They are not
commands, so they are hidden from the slash menu. `scout-recon` also reads the two files in
`references/`: the recon checklist and the portal profile schema.

## Configuration

Your settings live in `~/.claude/berlin-flats/config.toml`, next to the database (both move with
`BERLIN_FLATS_STATE_DIR`). Plugin updates never touch them. Run `/berlin-flats:init` to create the
file from `config/config.example.toml`. Without it, every script that needs settings stops with an
error; the example is never used as a fallback.

**Upgrading from 0.14.1 or older:** settings used to live inside the plugin folder. Copy your old
`config/config.toml` to `~/.claude/berlin-flats/config.toml` once.

The file holds:

- `[profile]`: your name, move-in window, contract type, Schufa and WBS status, employer. Used
  for message drafts, the application dossier and `status.ts`, never for filtering.
- `[search]`: the criteria below.
- `[goal]` (optional): `apply_from`, the date to start contacting landlords in earnest, and `bend`,
  what may give way first to last (`rent`, `size`, `rooms`, `postcodes`; anything left out stays
  firm). Used by `flat-owner`, never for filtering.
- `[portals]`: `enabled` lists the portals fetched over plain HTTP; the optional `browser` list narrows the portals `/berlin-flats:hunt-browser` sweeps (default: ImmoScout24, Immowelt, inberlinwohnen).
- `[scam_detection]`, `[contact]`, `[notifications]`: thresholds, message language and tone.

`[search]` fields (all values are yours to set):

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

**Some keys do nothing in the scripts.** `threshold_block`, `max_concurrent`,
`cache_ttl_listing_s`, `auto_send` and `notifications.desktop` are not read. The move-in dates are
used in message drafts and by `status.ts`, never for filtering.

Application documents (Schufa, payslips, ID, Mieterselbstauskunft, employer letter,
Mietschuldenfreiheit) are declared in `[documents]` blocks. They are commented out in the example;
until you fill them in, the dossier check reports all six as missing.

## Running it

```bash
cd plugins/berlin-flats
bun install
bun test                         # offline; uses its own settings, not yours
bun scripts/config.ts --init     # create your settings file if you have none
bun scripts/hunt.ts --json       # one hunt; writes to the state DB
bun scripts/board.ts             # web page to see and triage the flats (127.0.0.1:4747)
bun scripts/queue.ts pending     # what is waiting for you
bun scripts/queue.ts rank        # the same, ordered by fit score
bun scripts/queue.ts pipeline    # flats you have contacted or applied to
bun scripts/status.ts            # where the search stands against your goal; fetches nothing
bun scripts/contact.ts todo      # shortlisted flats that still need a message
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

### Triage board

`/berlin-flats:triage` (or `bun scripts/board.ts`) serves one page on this machine only and opens
it: **Today** (shortlisted flats with a step due), **To review** (ranked by fit, with Matches / Near misses / Incomplete filters), **Shortlist**
(change the stage from accepted to offer), **Snoozed** and **Rejected**. Every click is saved to
the database; **Undo** restores the previous verdict. Keys: `j`/`k` move, `a` accept, `r` reject,
`s` snooze, `c` contacted, `u` undo, `o` open the ad.

### Contacting landlords

Every shortlisted flat has one next step and a date it is due, so none can sit forgotten:

| Stage | Next step | Due |
|---|---|---|
| accepted | Contact or drop | 2 days after accepting, or `goal.apply_from` if later |
| contacted | Nudge once | 4 days after the message |
| contacted, nudged | Close as no reply | 4 days after the nudge |
| viewing | Apply or drop | the day after the viewing |
| applied | Ask about the status | 7 days after applying or last asking |
| offer | Answer it | at once |

1. `/berlin-flats:follow-up` writes the missing messages (triage does it too, when you are done) and
   saves them to the board.
2. **Contact** on the board shows the message to edit, copies it and opens the ad. You send it, by
   portal form, e-mail or phone.
3. The board asks "Did you send it?". **Yes** records the date and sets the next step.
4. Record the answer with one click: **Got a viewing**, **They said no**, **I applied**.

Nothing is sent for you, and replies are not read from your mailbox. The rule lives in
`scripts/next-step.ts`; the board, `status.ts` and the agents all use it.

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
repo root. It runs a hunt that fills the queue and sends nothing. It is not installed;
`automation/install.sh` installs all of the repository's jobs at once, not this one alone.

## Known problems

1. **ImmoScout24, Immowelt and inberlinwohnen need you present.** They refuse a plain HTTP client,
   so they are only covered while you run `/berlin-flats:hunt-browser`.
2. **Nothing runs on its own.** Until the scheduled job is installed, new listings appear only
   when you start a hunt.
3. **No alert when something fails.** Each run and its status is stored in `runs` and shown in the
   hunt footer and on the board, but nobody is told when a scheduled run fails.
4. **The rent medians are approximate.** One figure per district, labelled 2024, with 13.0 €/m² for
   any district not in the table.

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
references/                  recon checklist and profile schema for scout-recon
scripts/                     Bun/TypeScript pipeline and tests
portals/                     per-portal profiles (URL grammar, selectors, baselines)
recon/                       raw notes from portal profiling
config/config.example.toml   template for your settings
docs/                        probe evidence and design notes
DOD.md                       definition of done (outdated; see PRFAQ)
```

## Data sources and credits

Berlin postcode outlines (`scripts/data/berlin-postcodes.json`, simplified): Amt für Statistik Berlin-Brandenburg 2026 / Postleitzahlen, [CC BY 3.0 DE](https://creativecommons.org/licenses/by/3.0/de/). Details and changes: `scripts/data/SOURCES.md`.
