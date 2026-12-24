---
name: hunt
description: Search the portals that need no browser (Kleinanzeigen, degewo, GESOBAU, WBM), then open the triage board. Use for a quick search. For ImmoScout24, Immowelt or saved-search alerts use hunt-browser; for all portals at once use the flat-hunter agent.
argument-hint: "[--portal kleinanzeigen,wbm]"
allowed-tools: Bash, Read, Write, Agent
---

Run the berlin-flats hunt script to search for flats matching the criteria in your settings file.
If the script reports that there are no settings, stop and point the user to `/berlin-flats:init`.

First, check that dependencies are installed:

```bash
cd $CLAUDE_PLUGIN_ROOT && ls node_modules 2>/dev/null || bun install
```

Then run the hunt:

```bash
cd $CLAUDE_PLUGIN_ROOT && bun scripts/hunt.ts $ARGUMENTS 2>&1
```

After the hunt completes, report in a few lines how many new flats each group got and name any portal that failed. Do not print the listings: the board shows them.

Then follow `$CLAUDE_PLUGIN_ROOT/commands/triage.md` from Step 1, in this same turn: it checks the review band and opens the board.

Always repeat any `WARNING: not searched` line from the output: those districts from the settings were not covered.

If no results were found:
1. Check if the scraper returned HTML with a focused `bun test` case or a temporary Bun smoke script that imports `./scripts/scrape.ts`.
2. Report the tier used and HTML length
3. Still open the board: earlier flats may be waiting there
