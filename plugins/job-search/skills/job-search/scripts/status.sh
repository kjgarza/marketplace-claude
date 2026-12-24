#!/usr/bin/env bash
# Where the job search stands: a short JSON report from the pipeline ledger. Read-only, no network.
#
# Usage: status.sh <file> [--top N] [--follow-up-days N] [--today YYYY-MM-DD]
#   <file>              <leads_dir>/pipeline.json
#   --top N             items shown per group (default 5); `count` is always the full number
#   --follow-up-days N  days without news before a follow-up is due (default 10)
#   --today             report as of this date (for tests)
#
# Groups, each {count, top[]}:
#   reply_unanswered   the company wrote after the user's last message
#   follow_up_due      submitted or interviewing and quiet; longest quiet first
#   sent_date_unknown  submitted or interviewing without a readable applied_on or last_contact_on
#   deadlines          not sent yet, deadline within 14 days or past (days_left < 0)
#   unsent             package ready (prepared, notified, approved), best score first
#   to_prepare         scored, marked AUTO-PREPARE, no package yet
#   undecided          scored and waiting for the user's yes or no; held jobs last
#
# Exit codes: 0 ok, 2 usage error or malformed ledger, 3 ledger not found.
set -euo pipefail

die() { echo "status: $*" >&2; exit "${2:-2}"; }
USAGE="usage: status.sh <file> [--top N] [--follow-up-days N] [--today YYYY-MM-DD]"

[[ $# -ge 1 && "$1" != --* ]] || die "$USAGE"
FILE="$1"; shift
TOP=5
# 10 days: past the usual one-week reply window, early enough that the role is likely still open.
WAIT=10
TODAY="$(date +%F)"
while [[ $# -gt 0 ]]; do
  [[ $# -ge 2 ]] || die "$USAGE"
  case "$1" in
    --top)            [[ "$2" =~ ^[0-9]+$ ]] || die "--top needs a number"; TOP="$2" ;;
    --follow-up-days) [[ "$2" =~ ^[0-9]+$ ]] || die "--follow-up-days needs a number"; WAIT="$2" ;;
    --today)          [[ "$2" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || die "--today needs YYYY-MM-DD"; TODAY="$2" ;;
    *) die "$USAGE" ;;
  esac
  shift 2
done
command -v jq >/dev/null || die "jq is required"
[[ -e "$FILE" ]] || die "ledger not found at $FILE" 3
jq -e 'type == "object" and (.jobs | type == "object")' "$FILE" >/dev/null 2>&1 \
  || die "$FILE is not a valid ledger (invalid JSON or no \"jobs\" object)"

jq --arg today "$TODAY" --argjson top "$TOP" --argjson wait "$WAIT" '
  # Day number of a YYYY-MM-DD string; null for anything else.
  def day: if type == "string" then (try (strptime("%Y-%m-%d") | mktime / 86400 | floor) catch null) else null end;
  def ymd: . * 86400 | strftime("%Y-%m-%d");
  def group(f): {count: length, top: (.[:$top] | map(f))};
  def base: {url, company, role, status, score};
  def verdict: [.recommendation, .action] | map(strings) | join(" | ");
  def has_contacts: (.contacts == true) or ((.contacts | type) == "array" and (.contacts | length) > 0);

  ($today | day) as $now
  | [.jobs | to_entries[] | select(.value | type == "object") | .value + {url: .key}
     | (.applied_on | day) as $applied | (.last_contact_on | day) as $contact
     | (.last_reply_on | day) as $reply | (.follow_up_on | day) as $planned
     | ([$applied, $contact] | max) as $sent
     | . + {
         _sent: $sent,
         _applied: $applied,
         _discovered: (.discovered | day),
         _updated: (.updated | day),
         _left: ((.deadline | day) as $d | if $d == null then null else $d - $now end),
         # A planned date counts until something newer happens; after that the default wait applies.
         _due: (if $planned != null and $planned > ([$sent, $reply] | max // -1) then $planned
                elif $sent == null then null
                elif $reply != null and $reply > $sent then null
                else $sent + $wait end),
         _held: (verdict | test("\\bh[eo]ld\\b"; "i"))
       }] as $jobs
  | ($jobs | map(select(.status == "submitted" or .status == "interviewing"))) as $sent
  | ($jobs | map(select(.status == "scored" and ([.recommendation, .action] | map(strings | test("^(PASS|EXPIRED)\\b")) | any | not)))) as $open
  | ($open | map(select(verdict | test("AUTO-PREPARE")))) as $prepare
  | {
      as_of: $today,
      ledger_updated: .updated,
      total: ($jobs | length),
      by_status: ($jobs | group_by(.status) | map({key: (.[0].status // "none"), value: length}) | from_entries),
      sent_last_7_days: ($jobs | map(select(._applied != null and $now - ._applied >= 0 and $now - ._applied < 7)) | length),
      sent_last_30_days: ($jobs | map(select(._applied != null and $now - ._applied >= 0 and $now - ._applied < 30)) | length),
      days_since_new_job: ($jobs | map(._discovered | numbers) | max | if . == null then null else $now - . end),
      expired_last_14_days: ($jobs | map(select(.status == "expired" and ._updated != null and $now - ._updated <= 14)) | length),
      next_follow_up_on: ($sent | map(._due | numbers | select(. > $now)) | min | if . == null then null else ymd end),
      reply_unanswered: ($sent | map(select(._due == null and .last_reply_on != null and (.last_reply_on | day) != null))
        | sort_by(.last_reply_on) | group(base + {last_reply_on, last_reply})),
      follow_up_due: ($sent | map(select(._due != null and ._due <= $now)) | sort_by(._sent // ._due)
        | group(base + {applied_on, last_contact_on, last_contact, due_on: (._due | ymd),
                        days_quiet: (if ._sent == null then null else $now - ._sent end), has_contacts: has_contacts})),
      sent_date_unknown: ($sent | map(select(._sent == null and ._due == null and (.last_reply_on | day) == null))
        | sort_by(.company) | group(base + {updated})),
      deadlines: ($jobs | map(select((.status | IN("discovered", "scored", "preparing", "prepared", "notified", "approved")) and ._left != null and ._left <= 14))
        | sort_by(._left) | group(base + {deadline, days_left: ._left})),
      unsent: ($jobs | map(select(.status | IN("prepared", "notified", "approved"))) | sort_by(-(.score | numbers) // 0)
        | group(base + {package, days_since_found: (if ._discovered == null then null else $now - ._discovered end), has_contacts: has_contacts})),
      to_prepare: ($prepare | sort_by(._held, (-(.score | numbers) // 0)) | group(base + {recommendation, action, held: ._held})),
      undecided: (($open - $prepare) | sort_by(._held, (-(.score | numbers) // 0)) | group(base + {recommendation, action, held: ._held}))
    }' "$FILE"
