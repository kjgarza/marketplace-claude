---
name: triage
description: Review pending and review-band flat listings. Auto-adjudicates review-band listings with the scam-judge agent, then opens a local web page to accept, reject, snooze or contact each. Use to see and decide on flats already found; it does not search. For a full report on one flat use assess.
allowed-tools: Bash, Read, Write, Agent
---

Resolve Bun once:

```bash
BUN_BIN="$(command -v bun 2>/dev/null || true)"
for c in "${HOME:-}/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
  [ -n "$BUN_BIN" ] && break; [ -x "$c" ] && BUN_BIN="$c"
done
: "${BUN_BIN:=bun}"
```

## Step 1 — Adjudicate the review band with scam-judge

Load listings the rule-based scorer left in the inconclusive `review` band (scam score 0.55–0.84):

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/queue.ts review
```

For **each** review listing, launch the `scam-judge` agent (haiku) with the listing JSON as context and `plugin_root: $CLAUDE_PLUGIN_ROOT` (the resolved absolute path) in the prompt. Apply its verdict:

- `block` → `set-verdict.ts --id <id> --verdict rejected --reason "scam-judge: <top reason codes>"`
- `ok` → `set-verdict.ts --id <id> --verdict pending`
- `review` → leave as `review`; it will be surfaced to you below. This includes a `SKILL_MISSING` reason: tell the user the scam rules did not load and do not treat it as a judgment.

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/set-verdict.ts --id <id> --verdict <verdict> --reason "<reason>"
```

## Step 2 — Open the board

Start the board as a background command (`run_in_background: true`); it keeps serving until the session ends:

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/board.ts
```

It opens `http://127.0.0.1:4747` in the browser: **Today** lists the shortlisted flats with a step due, **To review** the new ones ranked by fit, with Accept, Reject, Snooze, Mark contacted and undo. Each click is saved straight to the database. Give the user the address and do not ask about listings one by one. If the port is taken by another program, add `--port <n>`.

## Step 3 — Contact messages

When the user says they are done with the board, follow Steps 1 and 2 of `$CLAUDE_PLUGIN_ROOT/commands/follow-up.md` in this same turn: they write the missing messages for the flats just accepted and save them to the board. Then tell the user that the drafts are under **Today** and **Shortlist**.

## Step 4 — Calibration

After that, run the feedback loop and surface its suggestions:

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/calibrate.ts
```

Relay any calibration suggestions (e.g. districts to drop, threshold tweaks) to the user — these are concrete edits they can make to their settings file (path: `scripts/config.ts --path`).
