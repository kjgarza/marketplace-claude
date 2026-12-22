---
name: init
description: Create or update your berlin-flats settings (search criteria and applicant profile), stored outside the plugin so updates keep them
argument-hint: "[name=<profile>] [districts=<comma-separated>] [move_in_earliest=YYYY-MM-DD] [move_in_latest=YYYY-MM-DD] [max_warm_rent_eur=<number>] [min_rooms=<number>] [max_rooms=<number>]"
allowed-tools: Read, Edit, Bash
---

# Set up berlin-flats

Settings live in `config.toml` in the user's data folder (default `~/.claude/berlin-flats/`), next to the database. Never write settings inside the plugin folder: each update replaces it.

## Steps

1. Create the file if it does not exist, and get its path. This never overwrites existing settings:

   ```bash
   cd $CLAUDE_PLUGIN_ROOT && { [ -d node_modules ] || bun install; } && bun scripts/config.ts --init
   ```

   It prints `created <path>` or `exists <path>`.

2. Read that file.

3. Parse `$ARGUMENTS` as optional `key=value` pairs: `name`, `districts` (comma-separated), `move_in_earliest`, `move_in_latest`, `max_warm_rent_eur`, `min_rooms`, `max_rooms`.

4. If the file was just created, every value in it is an example. Ask the user for at least the districts or postcodes, the rent cap, the minimum size and rooms, their name, employer, move-in window, and whether their Schufa report is ready. Remove the example `postcodes` if the user gives none.

5. If the file existed and will change, back it up first: `cp <path> <path>.bak`.

6. Change only the given values with `Edit`; keep everything else, comments included. Claude Code asks the user to approve edits under `~/.claude`; if the edit is refused, show the changes and say that nothing was saved.

7. Confirm the file still loads (`cd $CLAUDE_PLUGIN_ROOT && bun scripts/browser-plan.ts`), list what changed, and point the user to `/berlin-flats:hunt`.
