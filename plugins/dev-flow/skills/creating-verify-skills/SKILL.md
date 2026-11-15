---
name: creating-verify-skills
description: This skill should be used when the user asks to "create a verify skill", "make a verification skill for this repo", "set up verify for this app", or when a project has no scripted way to prove its UI, CLI or service behaviour and work keeps being reported done without evidence. Generates a project-local verify skill, named after the app, that launches the real app, drives it the way a user does, captures evidence for every mapped screen and state, and is proven once before handover.
disable-model-invocation: true
---

# Creating verify skills

Generate `.claude/skills/verify-<app>/` in the current repo: a skill that lets any later agent prove the app works by driving it, and that defines what "every screen and state" means for this app. The reader of the generated skill is an agent arriving cold, mid-task. Write for that reader.

Adapted from the `create-verification-skill` idea in cursor/plugins `pstack`.

## Why

"Done" claims fail in two ways: the agent never ran the app, or it checked one convenient screen and missed the others (a fixture state left in the old layout, an empty state never opened). The generated skill fixes the first with a launch-and-drive recipe and the second with a state map that a proof must cover.

## Step 1: Interview the repo, not the user

Answer from the codebase. Ask the user only what cannot be observed.

| Question | Where to look |
|---|---|
| **Surface**: what does a user touch (web UI, CLI, API, bot)? Pick the primary one, note the rest | routes, `bin`, README |
| **Run**: how does it start locally? Ports, env vars, seed data, auth | `justfile`, package scripts, README. Prefer `just` recipes |
| **Drive**: what harness already exists? | Playwright specs first, then curl-able endpoints, then a PTY for CLIs |
| **Observe**: what evidence can be captured? | screenshots, response bodies, terminal transcripts, DB rows, logs |
| **States**: which fixtures or flags switch a screen between empty, loading, error and populated? | fixture files, seed scripts, query params, feature flags |
| **Isolate**: can a second instance run beside the user's (port, data dir)? | config, env |

| **Shared**: is `.claude/` gitignored? Do worktrees get the skill? | `.gitignore`, `git check-ignore -v .claude/skills/x` |

If the app does not build or start, stop and report that precisely. Do not generate a skill against a broken base.

If `.claude/` is ignored, the skill would exist in one checkout only and never reach worktrees, where most work happens. Change the rule to `.claude/*` plus `!.claude/skills/`, and tell the user.

If no browser harness exists for a web app, give the skill folder its own `package.json` with Playwright, so the app's dependencies stay untouched. Do not drive the user's logged-in Chrome: verification must be repeatable without their session.

## Step 2: Write `.claude/skills/verify-<app>/SKILL.md`

Frontmatter: `name: verify-<app>`, and a `description` that names the app, its surface and when to use it ("before claiming any UI change to <app> is done").

Sections, each filled with what Step 1 found. No placeholders.

- **Launch**: the exact command, how to tell the app is usable (not merely that a port answers), and teardown. Must work from an empty data dir, including migrations and seed.
- **Doctor**: one read-only check that the instance is worth driving: process up, right build, port owned by this run.
- **Drive**: the harness recipe with real routes, selectors and commands from this repo. Prefer roles, labels and data attributes over coordinates.
- **Evidence**: what a proof contains and where it is saved (default `.verify/<date>-<slug>/`, gitignored).
  - Web UI: a screenshot of every row in the state map at 390px and 1280px wide.
  - Capture the action and the resulting state, not only the final screen.
  - Check side effects (rows written, files created, messages sent) as well as what is visible.
  - Use the real user path. No internal setters or test-only endpoints.
- **Report**: the format in Step 5 below, copied in.
- **Cleanup**: stop only what this run started. Never kill by process name. Never delete the evidence.

Any helper script is executable, lives in the skill folder, and has its invocation shown in the skill body.

### Driver script rules (learned on the first pilot)

One script that launches, drives, captures and reports beats prose steps: the agent runs one command and pastes the report.

- **Own the server.** Start the app on a dedicated port, refuse to run if that port already answers, stop only the process the script started.
- **Fresh profile per state.** A new browser context for each state and width, so no state leaks into the next.
- **Wait in assertions.** Check visibility with a waiting assertion, never an instant one. An instant check right after navigation reports a working screen as broken.
- **Viewport screenshots, not full-page.** Fixed headers and action bars are painted across the middle of a full-page capture and look like layout bugs. Capture the viewport, plus a second shot scrolled to the end when the page scrolls.
- **Fail on page errors.** An uncaught exception fails the row even when the assertions pass.
- **Print what was not driven.** Rows the script cannot reach are listed in the script with their reason and printed under "Not verified" on every run, as are rows excluded by a filter.
- **Look at the evidence.** After the proof run, open at least two screenshots. Passing assertions do not show a broken capture.

## Step 3: Write the state map

`.claude/skills/verify-<app>/states.md` is the list a proof must cover. One row per screen and state:

```markdown
| Screen | State | How to reach it | Proves it works |
|---|---|---|---|
| /venues | populated | seed `fixtures/venues.json`, open `/venues` | 12 cards, each with image and price |
| /venues | empty | start with `SEED=none`, open `/venues` | empty-state illustration and "Add venue" action |
| /venues/:id | error | open `/venues/does-not-exist` | 404 page, link back to list |
```

Seed it from routes, fixtures, commands and menus. Include every fixture state that exists in the repo: those are the ones that get missed. For a CLI or API, rows are commands or endpoints with their main input classes.

If a state cannot be reached with the current seed data, leave the row in and write the reason in the last column. Never drop a row to make a run pass.

## Step 4: Prove it once

Run the generated skill end to end: launch, doctor, drive at least one screen in two different states, capture evidence, clean up. Then confirm the evidence still exists after cleanup.

Fix what fails and run cleanup after every failed attempt. A generated skill that was never executed is a draft: say so and do not hand it over as finished.

If the proof ran against a stand-in (local stack in place of the deployed one), list each setup step the stand-in did that the real target will not.

## Step 5: Wire it in

Add to the repo's `CLAUDE.md`:

```markdown
## Verification

Before saying a change to the app is done, run the `verify-<app>` skill and report with its format. A screen or state without evidence is reported as not verified, never as done.
```

The report format the generated skill must use:

```markdown
### Verified
| Screen | State | Width | Evidence |
### Not verified
| Screen | State | Reason |
### Changed since last run
```

`Not verified` is always printed, with "None" when empty.

## Limits to state in the generated skill

- It proves behaviour and coverage, not visual quality. For a redesign, follow it with a critique of the screenshots against the reference (`design:design-critique`).
- The state map goes stale. When a route, fixture or command is added, the same change adds its row.

## Output

Report to the user: the generated file paths, the state-map row count, what the proof run covered, and any row that could not be reached.
