---
tags:
  - brief
project: "Dev.marketplace"
repo: "aves/marketplace-claude"
serves: "G1"
status: active
review: "2026-12-31"
created: "2026-11-30"
updated: "2026-11-30"
---

# marketplace-claude: a public Claude Code plugin marketplace that people outside this repo install, with evals guarding every plugin that counts

## Why

This repo serves G1 (agent engineering, see Kristian's goals): it is the best candidate for "a platform-level agent system others use". It is already public and installable with `claude plugin marketplace add kjgarza/marketplace-claude`, and it lists 19 plugins in `marketplace.json`. What's missing is proof: no measured outside use, and only the job-search plugin has an eval suite. Evals plus real users turn a personal toolbox into a platform.

## Definition of done

- [ ] Every plugin listed in `marketplace.json` today has a `claude plugin eval` suite that runs in CI (evidence: CI green on main)
- [ ] Bookclub eval pilot run and decided: continue or drop the eval approach (evidence: result in the PR or an issue). Task "Pilot claude plugin eval on bookclub"
- [ ] Outside use measured: installs, stars, forks or issues from people other than Kristian (evidence: GitHub insights or a named user): at least 10 people outside this account, or 1 other team
- [ ] Explore: what to add to the plugin schema (`marketplace.json` / `plugin.json`), for example eval status or maturity. Not decided
- [ ] README lists only maintained plugins, each with a one-line install and its eval status (evidence: README on main)

## Non-goals

- New plugins without an eval or a user other than Kristian.
- Plugins built for personal errands (for example berlin-flats, finanz-pilot) do not count toward this brief's DoD. They may live here but are tracked elsewhere.
- Codex portability until the platform set has evals.

## Constraints

- The repo is public: no personal data, employer details, credentials or private paths in plugins, docs or evals.
- Changes to a plugin ship with a version bump.
- No AI-attribution trailers in commits or PR bodies.

## Gotchas

- A plugin listed in the README is not a plugin someone uses. Done needs evidence from outside this account.
- An eval that only runs locally is not a guard; it must run in CI.
- Eval runs with real models cost tokens and hit rate limits; a skipped run is not a pass.
- Stars from your own accounts or bots don't count.

## Pointers

- Tasks: `task project:Dev.marketplace`, `task project:Dev.marketplace.evals`
- Plugins: `plugins/`; marketplace manifest: `.claude-plugin/`
- Verify: `claude plugin eval` per plugin. No verify skill yet.
- Related: the `dev-flow:creating-verify-skills` skill lives here
