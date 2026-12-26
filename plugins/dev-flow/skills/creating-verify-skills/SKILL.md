---
name: creating-verify-skills
description: This skill should be used when the user asks to "create a verify skill", "make a verification skill for this repo", "set up verify for this app", or when a project has no scripted way to prove its UI, CLI, service or plugin behaviour and work keeps being reported done without evidence. Generates a project-local skill named verify that drives the real thing the way a user does, records evidence for every mapped state, and is proven once before handover.
---

# Creating verify skills

Generate `.claude/skills/verify/` in the current repo: a skill that lets any later agent prove the work by running it, and that defines what "every state" means for this project. Write for an agent arriving cold, mid-task.

The name is exactly `verify`, one per repo, at the repo root. A repo skill with that name replaces the built-in `/verify`, and Claude is told to run it before committing. So never set `disable-model-invocation` on the generated skill: Claude must be able to run it.

For launching an app, build on the built-in `run-skill-generator` when it is available. This skill adds the state map, the two modes, the report and the contract.

## Step 1: Read the repo, pick the recipe

Read the repo's `CLAUDE.md` first. Answer from the codebase; ask the user only what cannot be observed.

| Question | Where to look |
|---|---|
| What does a user touch? | routes, `bin`, bot handlers, plugin manifest, README |
| How does it start? Ports, env vars, seed data | `justfile`, package scripts, README |
| What harness already exists? | end-to-end specs, fixtures, test scripts |
| Which states exist? | fixtures, flags, menus, error branches |
| Can a second instance run beside the user's? | config, env: port, data dir |
| Is `.claude/` ignored? | `git check-ignore -v .claude/skills/verify/SKILL.md` |

Pick by what the user touches, and read that file before writing the driver:

| Type | Recipe |
|---|---|
| Web app or static site | [references/web.md](references/web.md) |
| Bot, API or worker | [references/service.md](references/service.md) |
| Command-line tool | [references/cli.md](references/cli.md) |
| Claude Code plugin | [references/plugin.md](references/plugin.md) |

If the project does not build or start on the untouched branch, stop and report exactly what failed. Do not generate a skill against a broken base, and do not mock around it.

## Step 2: Write the folder

```
.claude/skills/verify/
  SKILL.md       launch, doctor, quick, full, evidence, report, limits
  states.md      the state map, and the only list of rows
  verify.*       the driver, in the repo's own language
  contract.mjs   or contract.py, copied unchanged from assets/
  watch-paths    one path prefix per line, "#" for comments
```

Copy [assets/contract.mjs](assets/contract.mjs) or [assets/contract.py](assets/contract.py). Never write your own, and never edit the copy. It parses the map, picks the rows, checks flags, writes the report and sets the exit code. The driver supplies one function per row id, plus an optional `setup` that starts the server and returns its teardown.

In `.gitignore`, add `.verify/`. If skills are ignored, un-ignore only this one, so other local skills stay private. Replace the old rule; lines added after it have no effect while its parent folder stays ignored.

If the old rule ignored all of `.claude/`:

```
.claude/*
!.claude/skills/
.claude/skills/*
!.claude/skills/verify/
```

If it ignored only `.claude/skills/`:

```
.claude/skills/*
!.claude/skills/verify/
```

Check both ways with `git check-ignore -v`: `verify/SKILL.md` is not ignored, and another skill still is.

Change no app code and add no app dependency. A harness dependency goes in the skill folder's own `package.json`, with its `node_modules` ignored.

## Step 3: Write the state map

`states.md` holds one table with exactly these columns. Drivers never repeat the list.

```markdown
| Id | Surface | State | Touches | How to reach it | Proves it works | Not driven because |
|---|---|---|---|---|---|---|
| `home.smoke` | /venues | populated | `*` | open /venues with the seed | 12 cards with price | |
| `venues.empty` | /venues | empty | src/venues/, src/shared/ | start with no seed | "Add venue" action | |
| `venues.live` | /venues | real data source | src/venues/ | fetch from the live API | cards match the API | paid: calls the real API |
```

- **Touches**: comma-separated path prefixes from the repo root. `*` marks the smoke row, which always runs; at least one row needs it. Fill the rest from the imports of each surface.
- **Shared code goes on every row that uses it**: entry point, router, state, storage, shared components, styles, config. A quick run picks rows by their own Touches only. A shared file listed on some rows but not all of them skips the others without a word, because one matching row is enough to count the file as covered. `*` on the smoke row covers nothing. Follow each surface's imports all the way down, not only its own folder.
- **Not driven because**: empty when the row is driven. Start with `paid:` when `--paid` should unlock it.
- Seed rows from routes, commands, handlers and fixtures, including empty and error states. Include every fixture state: those are the ones that get missed.
- A build-time variant (theme, locale, feature flag) is its own app. Each surface it changes gets one row per variant, with ids ending `.<variant>`.
- A row that cannot be driven stays, with the reason. Never drop a row to make a run pass.

## The contract

| | Quick (`--quick`) | Full (no flag) |
|---|---|---|
| When | before a commit | before saying done, and before a PR |
| Runs | rows whose Touches match the diff, plus smoke | every free row |
| Budget | under 60 seconds | under 5 minutes |

Flags: `--quick`, `--slug <name>`, `--only <text>`, `--paid`, `--doctor`. The driver passes them all to the contract. `--doctor` runs `setup` and its teardown and writes nothing, so put the check that the instance is worth driving inside `setup`. Without `--slug`, the folder is `run`, `quick` or `partial` by mode, so a quick run keeps the day's full report.

Exit codes: 0 all driven rows passed, 1 a row failed or has no driver, 2 could not run.

`.verify/<date>-<slug>/report.md` starts with `mode: quick`, `mode: full` or `mode: partial` (with `--only`), followed by `### Verified` (Id, State, Evidence) and `### Not verified` (Id, State, Reason). A changed file under `watch-paths` that no row covers is listed under Not verified. An interrupted run writes no report, so a Stop hook that reads it cannot accept half a run.

## Rules for every driver

- **Go in where a user goes in**: a page, a command, an incoming message. Calling an internal function that skips that entry point is not verification, and neither are unit tests alone.
- **Name every stand-in.** A faked far end (model, chat platform, API) appears in the evidence as `stand-in: <what>`, and the real one gets its own row under Not verified.
- **Never** send a real message or email, deploy, write to a real database, or read `.env`.
- **What is under test does not get your environment.** Pass it only the variables the driver names, plus a temporary `HOME`. An inherited variable can point a row at real data or a real account. A paid row that needs a login names the real `HOME` or key itself.
- **A clean environment does not stop `.env` files.** Vite, Bun and others load the repo's own. Set a stand-in for each variable there that points at real data or a real account, since a variable already set wins (tested with Vite and Bun). Find the names in the code, where the variables are read: do not open `.env`, and read rules often block `.env.example` too.
- **Run `just` with `--no-dotenv`.** A justfile with `set dotenv-load` reads `.env` from its folder or a parent, and `set dotenv-override` lets the file beat your stand-ins.
- **Paid or live rows** run only with `--paid`, and an agent passes it only after the user says yes.
- **Fresh state for every row.** Use your own port, refuse one that already answers, and stop only processes the run started.
- **Fail on uncaught errors**, even when the assertions pass.

## Step 4: Write the generated SKILL.md

Frontmatter: `name: verify`, and a `description` saying what the project is, what gets driven, and "Use before every commit (--quick) and before claiming work is done (full)".

The first heading is `# Verify <app>`. Then, filled with what Step 1 found and no placeholders: setup, doctor, quick, full, evidence, report (paste `report.md`), limits, adding a row. Keep two habits from the built-in skill it replaces:

- Start from the diff: say which rows it touches before running.
- Try at least one thing off the happy path by hand, and report what happened.

State these limits: it proves behaviour and coverage, not visual quality; the map goes stale, so a new route or command adds its row in the same change; uncovered files are found among uncommitted changes only, so run quick before committing.

Add to the repo's `CLAUDE.md`:

```markdown
## Verification

Run the `verify` skill with `--quick` before a commit, and in full before saying work is done. Report with its report.md. A state without evidence is not verified.
```

## Step 5: Prove it

Run all four in a clean checkout and keep the output for the PR body, or the commit message where there is no remote.

1. **Full run**: exit 0, the time, the report. Open at least two pieces of evidence and look at them.
2. **Quick run** after changing one watched file: the time and which rows ran. Then one after changing a shared file: every row that uses it ran.
3. **Deliberate break** in the app: the right row is FAILED and the exit code is 1. Revert, and show the diff holds only skill files, `.gitignore` and docs.
4. **Pickup**: a new session loads this skill, not the built-in one. This should print `# Verify <app>`:

```bash
claude -p "/verify Reply with only the first heading of this skill's instructions. Use no tools." --setting-sources project --model haiku --max-budget-usd 0.10
```

Anything not run is listed as not verified. If a row fails because the app is wrong, report it and leave the app alone.

## Output

Report the file paths, the row count, what each proof run showed, and every row not verified with its reason.
