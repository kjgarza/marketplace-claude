---
description: Assess a flat listing (DB id or pasted URL) — fit score, scam score, Mietspiegel delta, plus a qualitative Berlin-rental report. Use for a full opinion on one flat; to go through all new flats use triage.
argument-hint: "[listing-id | listing-url]"
allowed-tools: Bash, Read, WebFetch
---

Read the `skills/flat-assessment` skill first — it defines the method and the report template.

Resolve Bun once:

```bash
BUN_BIN="$(command -v bun 2>/dev/null || true)"
for c in "${HOME:-}/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
  [ -n "$BUN_BIN" ] && break; [ -x "$c" ] && BUN_BIN="$c"
done
: "${BUN_BIN:=bun}"
```

## Step 1 — Obtain the listing

**If `$1` is a number** (DB id):

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/assess.ts --id $1
```

**If `$1` is a URL:** fetch the expose page (browser tools for ImmoScout24 — its bot wall blocks plain HTTP; WebFetch is fine for Kleinanzeigen). Extract into a listing JSON: `url`, `title`, `description` (Objektbeschreibung + Ausstattung + Lage text), `cold_rent`, `warm_rent`, `sqm`, `rooms`, `district`, `posted_at` (Veröffentlicht date), plus any Kaution/Nebenkosten figures into the description. Write the JSON to a file with `Write` (never into a shell argument: ad text contains quotes and `$`), then:

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/assess.ts --json-file <path-to-listing.json> --save
```

`--save` stores it (verdict `pending`) so `/triage` and the pipeline can track it afterwards.

**If no argument:** show `queue.ts rank` output and ask which listing to assess.

## Step 2 — Report

Apply the `flat-assessment` skill: present the fit factor table from the script output, then work the qualitative checklist (money, contract, object, location, market signal) against the listing text. Use `skills/berlin-context` for Mietspiegel, district, and legal facts.

Finish with the output template's Verdict section — recommendation, quantified risks, single next action.

## Step 3 — Optional follow-through

If the verdict is positive, offer the next pipeline steps: draft a contact message (`scribe`, with `plugin_root: $CLAUDE_PLUGIN_ROOT`, the resolved absolute path, in the prompt), or `/berlin-flats:prepare-application <id>` if a viewing already happened. The settings path for `scribe` is the output of:

```bash
cd $CLAUDE_PLUGIN_ROOT && "$BUN_BIN" scripts/config.ts --path
```

Pass it as `config_path`. If the command fails, stop and point the user to `/berlin-flats:init`.
