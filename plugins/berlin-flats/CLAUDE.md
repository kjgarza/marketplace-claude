# CLAUDE.md: berlin-flats

For changing the plugin's code. `AGENTS.md` is a symlink to this file. Which command to use when is
in [README.md](README.md); settings, scripts and internals are in [docs/reference.md](docs/reference.md).
Keep the "Which one do I use?" table in the README only, and update it with any command or agent change.

## Purpose

`berlin-flats` is a small Berlin rental hunting plugin. It currently:
- loads TOML config
- builds portal search URLs
- scrapes search/detail pages
- parses listings
- scores likely scams
- stores listings in SQLite
- runs a CLI hunt over plain HTTP, and ingests what the Chrome sweep collects
- serves a local triage board and tracks each flat through to an offer

## Current Runtime Snapshot

- Language: TypeScript (ESM)
- Runtime: Bun + TypeScript
- Database API: `bun:sqlite`
- HTML parsing: `cheerio`
- Config parsing: `@iarna/toml` (plugin config), `yaml` (portal profiles)
- Network fetch: built-in `fetch` with an identifying client; a refusal is recorded, never worked around
- Tests: `bun test` executed from `package.json`

## Important Files

- `~/.claude/berlin-flats/config.toml` — user search/profile settings (outside the plugin)
- `config/config.example.toml` — template that `/berlin-flats:init` copies
- `scripts/config.ts` — config loader
- `scripts/db.ts` — `bun:sqlite` schema and persistence helpers
- `scripts/scrape.ts` — HTTP client, pacing and block detection
- `scripts/parse-listing.ts` — portal parsers
- `scripts/scam-score.ts` — heuristic scam scoring
- `scripts/hunt.ts` — orchestration and CLI entrypoint
- `scripts/board.ts` + `scripts/board.html` — local triage web page (127.0.0.1 only; listing text is untrusted, render it with `textContent`)
- `scripts/sources/` — one plain-HTTP adapter per portal (`http-kleinanzeigen`, `http-degewo`, `http-gesobau`, `http-wbm`, `http-immoscout24`), registered in `sources/index.ts`; shared search/detail loop in `sources/common.ts`
- `scripts/health.ts` — drift classifier (selector/field/access/blocked) reading `runs` table + portal YAML baselines
- `scripts/portal-profile.ts` — YAML profile loader for `portals/<portal>.yaml`
- `portals/inberlinwohnen.yaml` — Berlin municipal housing companies aggregator (swept in Chrome, not by `hunt.ts`)
- `scripts/__tests__/*.test.ts` — current test coverage
- `portals/*.yaml` — portal recon profiles
- `agents/` — sub-agent docs for plugin workflows

## Working Agreements

- Treat this plugin as a focused automation tool, not a general framework.
- Prefer small, verifiable steps over broad rewrites.
- Keep parsing/scoring logic deterministic and easy to fixture-test.

## If You Work Here Later

Read this file, `README.md`, `package.json` and the tests in `scripts/__tests__/`. Tests use
`scripts/__tests__/fixtures/config.toml`, never the settings of whoever runs them.
