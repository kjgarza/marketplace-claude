---
name: verify
description: Proves changes to this Claude Code plugin marketplace by running the validator, validating and installing every plugin with the claude CLI, and driving the plugin scripts and hooks, with a Verified / Not verified report. Use before every commit (--quick) and before claiming work is done (full).
---

# Verify marketplace-claude

Run from the repo root. `states.md` is the only list of what is checked.

## Setup

Needs `python3` 3.10 or newer, `bash`, `git`, `jq`, `node`, `bun`, `task` (Taskwarrior) and `claude` on PATH. A missing tool fails its rows. `berlin-flats.tests` downloads its packages, so it needs the network. Nothing needs a login except the paid rows.

Start from the diff: run `git status`, find the rows in `states.md` whose Touches match, and say which ones before running.

## Run

A full run on main exits 1 while `finanz-pilot.loads` and `berlin-events.loads` fail on faults in those plugins. Report them; do not edit the map to hide them.

```bash
python3 .claude/skills/verify/verify.py --doctor          # map parses
python3 .claude/skills/verify/verify.py --quick           # before a commit
python3 .claude/skills/verify/verify.py --slug <what>     # before saying done, and before a PR
python3 .claude/skills/verify/verify.py --only <text>     # rows whose id contains <text>
```

`--paid` adds the job-search and bookclub evals, at most 2 USD each. **Ask the user first.** Their flags are checked against `claude plugin eval --help`, but the rows have not been run.

Exit 0: all driven rows passed. 1: a row failed. 2: could not run.

## Evidence and report

Each row writes `.verify/<date>-<slug>/<id>.txt` with every command, its input, output and exit code. Read the file of any row your change touches, then paste `report.md` in your reply, including "Not verified".

Also try one thing off the happy path by hand, such as an odd input to the script or hook you changed, and report what happened.

## Limits

- It proves behaviour and coverage, not the quality of what a skill tells a model to do. Only an eval or a real session proves that.
- Hooks get a stand-in event on stdin. That Claude Code fires them is not checked.
- The map goes stale. A new plugin, script, hook or test suite adds its row in the same change.
- Changed files that no row covers are found among uncommitted changes only, so run quick before committing.

## Adding a row

Add it to `states.md` with its Touches prefixes, then a driver under the same id in `verify.py`. A row that cannot be driven says why in "Not driven because". Never edit `contract.py`; it is a copy from `plugins/dev-flow/skills/creating-verify-skills/assets/`.
