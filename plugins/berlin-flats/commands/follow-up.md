---
description: Close the loop with landlords. Writes the messages that are missing for shortlisted flats, saves them to the board, and records what was sent or answered. Use to contact or chase landlords; for application documents after a viewing use prepare-application.
argument-hint: "[listing-id]"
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

Every shortlisted flat has one next step and a date it is due; `scripts/next-step.ts` holds the rule and the board's **Today** tab shows what is due. This command writes the messages. The user sends them.

## Step 1 — Find the missing messages

If `$1` is a listing id, write a message for that flat only: load it with `queue.ts listing $1` and use mode `inquiry`, or `nudge` when its verdict is `contacted` or `applied`. Otherwise:

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/contact.ts todo
```

`todo` lists at most five flats, most urgent first; `count` is the full number. `since` is the day the first message or the application went out.

## Step 2 — Write and save them

Get the settings path. If this fails, stop and point the user to `/berlin-flats:init`:

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/config.ts --path
```

For each flat, load it with `scripts/queue.ts listing <id>` and invoke the `scribe` agent with the listing JSON, the `mode`, `since` when set, `config_path` (the path above) and `plugin_root: $CLAUDE_PLUGIN_ROOT` (the resolved absolute path).

Save only the message body, without the subject line and the personalization note. Write it to a temporary file with the Write tool, never into a shell command, then:

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/contact.ts draft --id <id> --file <path>
```

## Step 3 — Hand over to the board

Start `scripts/board.ts` as a background command (`run_in_background: true`); if it is already running it only opens the page. Tell the user how many drafts are ready and that **Today** shows them: **Contact** copies the message and opens the ad, then asks whether it was sent.

If the user reports something here instead of on the board, record it after they confirm the flat:

| The user says | Run |
|---|---|
| I sent it | `contact.ts sent --id <id>` |
| We have a viewing | `set-verdict.ts --id <id> --verdict viewing --viewing-date YYYY-MM-DD` |
| We applied | `set-verdict.ts --id <id> --verdict applied` |
| They said no, or the flat is gone | `set-verdict.ts --id <id> --verdict dead --reason "<why>"` |
| We got an offer | `set-verdict.ts --id <id> --verdict offer`, then remind them of the deposit cap (3 cold rents, § 551 BGB) and the contract checks in `skills/berlin-context` |

After a viewing, recommend `/berlin-flats:prepare-application <id>`.
