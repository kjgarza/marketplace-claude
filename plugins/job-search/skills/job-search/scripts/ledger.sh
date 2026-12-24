#!/usr/bin/env bash
# Pipeline ledger: remember jobs between runs so later searches can skip them.
#
# Usage:
#   ledger.sh <file> init                       create the ledger if missing
#   ledger.sh <file> known <url> [<url> ...]    print the URLs that are already in the ledger
#   ledger.sh <file> list                       one line per job: url, status, score, company, role
#   ledger.sh <file> upsert <url> [field=value | field:=json ...]
#                                               add a job, or merge fields into an existing one
#
# <file> is <leads_dir>/pipeline.json. Shape:
#   {"$schema_note": "...", "updated": "YYYY-MM-DD", "jobs": {"<url>": {company, role, score, status, ...}}}
#
# upsert rules:
#   - `field=value` sets a string; `field:=json` sets raw JSON (score:=82, contacts:='[...]').
#   - Fields not named, unknown fields, unknown top-level keys and other jobs are kept as they are.
#   - status only moves forward: discovered < scored < preparing < prepared < notified
#     < approved < submitted < interviewing < offer < rejected = passed = expired.
#     A request that would move it back or sideways is ignored (other fields still apply)
#     and reported on stderr.
#     One exception: a job marked passed or expired can be reopened by a deliberate move to
#     preparing or any later status (e.g. the user skipped it, then applied). discovered and
#     scored never reopen it, so an automatic rescore leaves it alone. rejected is final.
#   - applied_on, last_contact_on, last_reply_on and follow_up_on must be a real YYYY-MM-DD date,
#     or null to clear them. They are never filled in automatically.
#   - A new job gets status "discovered" unless one is given, and discovered/updated dates.
#
# Writes go to a temp file, the previous ledger is copied to <file>.bak, then the temp
# file is moved into place. A file that is not valid JSON, or lacks a "jobs" object, is
# never modified.
#
# Exit codes: 0 ok, 2 usage error or malformed ledger, 3 ledger not found (known/list).
set -euo pipefail

die() { echo "ledger: $*" >&2; exit "${2:-2}"; }

[[ $# -ge 2 ]] || die "usage: ledger.sh <file> init|known|list|upsert ..."
FILE="$1"; CMD="$2"; shift 2
command -v jq >/dev/null || die "jq is required"

# Ranks mirror the status order in the header; terminal statuses share the top rank.
RANKS='{"discovered":0,"scored":1,"preparing":2,"prepared":3,"notified":4,"approved":5,"submitted":6,"interviewing":7,"offer":8,"rejected":9,"passed":9,"expired":9}'

check_file() {
  jq -e 'type == "object" and (.jobs | type == "object")' "$FILE" >/dev/null 2>&1 \
    || die "$FILE is not a valid ledger (invalid JSON or no \"jobs\" object); left unchanged"
}

# Replace the ledger with the content of $1 (a temp file), keeping a backup.
commit() {
  [[ ! -e "$FILE" ]] || cp -p "$FILE" "$FILE.bak"
  mv "$1" "$FILE"
}

new_ledger() {
  jq -n --arg d "$(date +%F)" \
    '{"$schema_note":"Keyed by job URL. status only moves forward; see skills/job-search/scripts/ledger.sh","updated":$d,"jobs":{}}'
}

case "$CMD" in
  init)
    if [[ -e "$FILE" ]]; then check_file; echo "exists: $FILE"; exit 0; fi
    mkdir -p "$(dirname "$FILE")"
    TMP="$(mktemp "$FILE.XXXXXX")"
    new_ledger > "$TMP"
    commit "$TMP"
    echo "created: $FILE"
    ;;
  known)
    [[ -e "$FILE" ]] || die "ledger not found at $FILE" 3
    check_file
    [[ $# -ge 1 ]] || die "usage: ledger.sh <file> known <url> [<url> ...]"
    printf '%s\n' "$@" | jq -R -r --slurpfile l "$FILE" 'select($l[0].jobs[.] != null)'
    ;;
  list)
    [[ -e "$FILE" ]] || die "ledger not found at $FILE" 3
    check_file
    jq -r '.jobs | to_entries[] | [.key, (.value.status // ""), (.value.score // "" | tostring), (.value.company // ""), (.value.role // "")] | @tsv' "$FILE"
    ;;
  upsert)
    [[ $# -ge 1 ]] || die "usage: ledger.sh <file> upsert <url> [field=value | field:=json ...]"
    URL="$1"; shift
    # New jobs are keyed by URL; a key another tool already added (e.g. "recruiter:acme") may be updated.
    [[ "$URL" == http* ]] || jq -e --arg u "$URL" '.jobs | has($u)' "$FILE" >/dev/null 2>&1 \
      || die "job key must be a URL, got: $URL"
    PATCH='{}'
    for a in "$@"; do
      if [[ "$a" == *:=* && "${a%%:=*}" != *=* ]]; then
        k="${a%%:=*}"; v="${a#*:=}"
        PATCH="$(jq -c --arg k "$k" --argjson v "$v" '. + {($k): $v}' <<<"$PATCH" 2>/dev/null)" \
          || die "invalid JSON for field $k: $v"
      elif [[ "$a" == *=* ]]; then
        k="${a%%=*}"; v="${a#*=}"
        PATCH="$(jq -c --arg k "$k" --arg v "$v" '. + {($k): $v}' <<<"$PATCH")"
      else
        die "bad argument (want field=value or field:=json): $a"
      fi
    done
    BAD="$(jq -r '
      [to_entries[] | select(.key | IN("applied_on", "last_contact_on", "last_reply_on", "follow_up_on"))
       | select(.value != null)
       # The round trip through mktime catches dates that do not exist, such as 2026-02-31.
       | select(.value as $v | (try ($v | strptime("%Y-%m-%d") | mktime | strftime("%Y-%m-%d")) catch null) != $v)
       | .key] | join(", ")' <<<"$PATCH")"
    [[ -z "$BAD" ]] || die "not a YYYY-MM-DD date: $BAD"
    REQ="$(jq -r '.status // empty' <<<"$PATCH")"
    if [[ -n "$REQ" ]]; then
      jq -e --argjson r "$RANKS" --arg s "$REQ" '$r[$s] != null' <<<null >/dev/null \
        || die "unknown status: $REQ"
    fi
    OLD="-"
    if [[ -e "$FILE" ]]; then
      check_file
      OLD="$(jq -r --arg u "$URL" '.jobs[$u].status // "-"' "$FILE")"
    else
      mkdir -p "$(dirname "$FILE")"
    fi
    TMP="$(mktemp "$FILE.XXXXXX")"
    trap 'rm -f "$TMP"' EXIT
    { if [[ -e "$FILE" ]]; then cat "$FILE"; else new_ledger; fi; } | jq --indent 2 \
      --arg url "$URL" --argjson patch "$PATCH" --argjson r "$RANKS" --arg d "$(date +%F)" '
      (.jobs[$url] // null) as $old
      | ($old.status) as $os | ($patch.status) as $ns
      | (if $old == null then ($ns // "discovered")
         elif $ns == null then ($os // "discovered")
         elif $os == null then $ns
         elif $r[$os] == null then $os
         elif ($os == "passed" or $os == "expired") and $r[$ns] >= 2 and $ns != "passed" and $ns != "expired" then $ns
         elif $r[$ns] > $r[$os] then $ns
         else $os end) as $status
      | .jobs[$url] = ({discovered: $d} + ($old // {}) + ($patch | del(.status))
                       + {status: $status, updated: $d})
      | .updated = $d' > "$TMP"
    commit "$TMP"
    trap - EXIT
    NEW="$(jq -r --arg u "$URL" '.jobs[$u].status' "$FILE")"
    [[ -z "$REQ" || "$REQ" == "$NEW" ]] || echo "ledger: kept status $NEW for $URL (requested $REQ would not move forward)" >&2
    if [[ "$OLD" == "-" ]]; then printf 'added\t%s\t%s\n' "$NEW" "$URL"; else printf 'updated\t%s\t%s\n' "$NEW" "$URL"; fi
    ;;
  *) die "unknown command: $CMD" ;;
esac
