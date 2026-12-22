#!/usr/bin/env bash
# berlin-flats-hunt — single hunt that fills the queue for the triage board. Sends nothing. Pure Bun, no LLM.
set -uo pipefail
source "$(dirname "$0")/../lib/headless-claude.sh"

JOB="berlin-flats-hunt"
# The installed plugin cache is versioned (<cache>/berlin-flats/<version>/): take the newest.
# CLAUDE_PLUGIN_CACHE=<repo root> uses the repo layout instead.
PLUGIN="$PLUGIN_CACHE/plugins/berlin-flats"
[ -d "$PLUGIN" ] || PLUGIN="$(ls -d "$PLUGIN_CACHE"/berlin-flats/*/ 2>/dev/null | sort -V | tail -n 1)"
PLUGIN="${PLUGIN%/}"
if [ ! -f "$PLUGIN/scripts/hunt.ts" ]; then echo "$JOB: berlin-flats not found under $PLUGIN_CACHE" >&2; exit 1; fi

# Quiet hours: skip the run entirely (no scraping) 22:00–07:00 Berlin.
if berlin_quiet_hours; then echo "$JOB: quiet hours, skipping"; exit 0; fi

# Resolve Bun across PATH and the common install dirs (Apple Silicon + Intel
# Homebrew, ~/.bun), since scheduled launchd jobs may run with a bare PATH.
BUN_BIN="$(command -v bun 2>/dev/null || true)"
for c in "${HOME:-}/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
  [ -n "$BUN_BIN" ] && break
  [ -x "$c" ] && BUN_BIN="$c"
done
: "${BUN_BIN:=bun}"
LD="$(log_dir "$JOB")"; LOG="$LD/$(date +%Y-%m-%d_%H%M%S).log"

# A plugin update installs a fresh copy without dependencies.
[ -d "$PLUGIN/node_modules" ] || (cd "$PLUGIN" && "$BUN_BIN" install --frozen-lockfile >>"$LOG" 2>&1)

(cd "$PLUGIN" && "$BUN_BIN" scripts/hunt.ts >>"$LOG" 2>&1) || { echo "$JOB: hunt failed, see $LOG" >&2; exit 1; }
echo "$JOB: done"
