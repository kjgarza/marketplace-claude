#!/usr/bin/env bash
# Unattended full job search (cron / launchd). Deployment glue, not skill logic.
# Usage: run-job-search.sh <repo-dir>
#   <repo-dir>  directory the session runs in. Config is resolved by
#               load-context.sh: $JOB_SEARCH_CONFIG, <repo-dir>/.claude/job-search.local.md,
#               then ~/.claude/job-search.local.md.
set -euo pipefail

REPO_DIR="${1:?usage: run-job-search.sh <repo-dir>}"
cd "$REPO_DIR"

STAMP="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
LOG_DIR="$REPO_DIR/.cron-logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/job-search-$STAMP.log"

# Untrusted web content is read here, so no bypassPermissions: edits are
# auto-accepted, everything else must match the explicit allowlist below.
# Set NOTIFY_CMD to your own notifier; if unset, no notification is sent.
# Rule syntax: `Bash(bash *fetch-job.sh *)` is a wildcard match. Don't mix `*` with the
# trailing `:*` prefix form (`Bash(bash *x.sh:*)`): Claude Code then treats the `*` as a
# literal and the rule never matches. File writes are gated by Edit(...) rules, not Write(...).
# Commands with shell variables, $(...) or loops are rejected regardless; SKILL.md says so.
ALLOWED='WebSearch WebFetch Read Glob Grep ToolSearch Agent Edit(leads/**) Bash(bash *load-context.sh*) Bash(bash *fetch-job.sh *) Bash(bash *fetch-board.sh *) Bash(bash *fetch-application-form.sh *) Bash(bash *ledger.sh *) Bash(jq *) Bash(qurl *) Bash(mkdir *) mcp__chrome-devtools__navigate_page mcp__chrome-devtools__take_snapshot'

{
  echo "[$STAMP] Starting scheduled job search"

  claude --permission-mode acceptEdits --allowedTools "$ALLOWED" --print '
Run the `/job-search:job-search` skill: a full job search.

Requirements:
- Read and follow the skill, starting with its Step 0 context loader. If it fails, stop and report the error.
- Save the results exactly as the skill specifies.
- Do not ask interactive questions.
- Stay within the skill search budget.
- Focus on currently open roles only.
'

  if [[ -n "${NOTIFY_CMD:-}" ]]; then
    bash -c "$NOTIFY_CMD" || echo "notify command failed"
  fi

  echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Finished scheduled job search"
} >> "$LOG_FILE" 2>&1
