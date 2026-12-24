#!/usr/bin/env bash
# Tests for skills/job-search/scripts/status.sh and the outreach date fields in ledger.sh.
# Synthetic data only, in a temp dir.
# Run: bash plugins/job-search/tests/status.test.sh   (needs bash and jq)
set -uo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")/../skills/job-search/scripts" && pwd)"
TMP="$(mktemp -d)"
trap 'trash "$TMP" 2>/dev/null || true' EXIT
F="$TMP/pipeline.json"
U="https://jobs.example.test"

PASS=0; FAIL=0
ok()   { PASS=$((PASS + 1)); echo "ok   $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL $1"; }

cat > "$F" <<JSON
{"updated":"2026-01-30","https://stray.example.test/":{"company":"Stray","status":"scored"},"jobs":{
 "$U/quiet":{"company":"Quiet","role":"A","status":"submitted","applied_on":"2026-01-10"},
 "$U/quieter":{"company":"Quieter","role":"A","status":"submitted","applied_on":"2026-01-02"},
 "$U/fresh":{"company":"Fresh","status":"submitted","applied_on":"2026-01-28"},
 "$U/nudged":{"company":"Nudged","status":"submitted","applied_on":"2026-01-01","last_contact_on":"2026-01-27","follow_up_on":"2026-01-20"},
 "$U/planned":{"company":"Planned","status":"interviewing","applied_on":"2026-01-01","follow_up_on":"2026-02-15"},
 "$U/undated":{"company":"Undated","status":"submitted","updated":"2026-01-05"},
 "$U/badcal":{"company":"Badcal","status":"submitted","applied_on":"last week"},
 "$U/replied":{"company":"Replied","status":"submitted","applied_on":"2026-01-05","last_reply_on":"2026-01-29","last_reply":"asked for a call"},
 "$U/pkg-low":{"company":"PkgLow","status":"prepared","score":60.5,"discovered":"2026-01-01","contacts":true},
 "$U/pkg-high":{"company":"PkgHigh","status":"approved","score":88,"discovered":"2026-01-20","contacts":[{"name":"Pat Example"}],"deadline":"2026-02-03"},
 "$U/go":{"company":"Go","status":"scored","score":70,"recommendation":"GO"},
 "$U/hold":{"company":"Hold","status":"scored","score":95,"recommendation":"STRETCH (hold)"},
 "$U/held":{"company":"Held","status":"scored","score":94,"recommendation":"NOTIFY-ONLY","action":"NOTIFY-ONLY (held: user decides)"},
 "$U/nullrec":{"company":"NullRec","status":"scored","score":null,"recommendation":null,"deadline":"2026-01-15"},
 "$U/deferred":{"company":"Deferred","status":"scored","score":80,"recommendation":"AUTO-PREPARE (deferred)"},
 "$U/pass":{"company":"Pass","status":"scored","score":40,"recommendation":"PASS"},
 "$U/pass2":{"company":"Pass2","status":"scored","score":66,"recommendation":"STRETCH","action":"PASS"},
 "$U/new":{"company":"New","status":"discovered","discovered":"2026-01-25"},
 "$U/lost":{"company":"Lost","status":"expired","updated":"2026-01-28"},
 "$U/old":{"company":"Old","status":"expired","updated":"2025-10-01"},
 "$U/no":{"company":"No","status":"rejected"}}}
JSON
BEFORE="$(cksum < "$F")"
OUT="$(bash "$SCRIPTS/status.sh" "$F" --today 2026-01-30)" || fail "status.sh exits 0"
t() { # t <name> <jq condition>
  if jq -e "$2" <<<"$OUT" >/dev/null 2>&1; then ok "$1"; else fail "$1"; fi
}

t "counts every job once, ignoring stray top-level keys" '.total == 21 and .by_status.submitted == 7 and .by_status.scored == 7'
t "follow-ups due: longest quiet first" '[.follow_up_due.top[].company] == ["Quieter","Quiet"] and .follow_up_due.count == 2'
t "due item says since when and how long it is quiet" '.follow_up_due.top[1] | .due_on == "2026-01-20" and .days_quiet == 20 and .url == "'"$U"'/quiet"'
t "a follow-up already sent, a planned date and a fresh application are not due" '[.follow_up_due.top[].company] | index("Nudged") == null and index("Planned") == null and index("Fresh") == null'
t "next follow-up date is the earliest one still ahead" '.next_follow_up_on == "2026-02-06"'
t "missing or unreadable sent date is reported as unknown, never due" '[.sent_date_unknown.top[].company] == ["Badcal","Undated"]'
t "an unanswered reply is its own group" '[.reply_unanswered.top[].company] == ["Replied"] and .reply_unanswered.top[0].last_reply == "asked for a call"'
t "unsent packages: best score first" '[.unsent.top[].company] == ["PkgHigh","PkgLow"]'
t "contacts may be a boolean or a list" '[.unsent.top[].has_contacts] == [true,true]'
t "undecided leaves out PASS and packages to build, held jobs last" '[.undecided.top[].company] == ["Go","NullRec","Hold","Held"]'
t "deferred packages are listed as to_prepare" '[.to_prepare.top[].company] == ["Deferred"]'
t "deadlines before sending, soonest first, past ones marked" '[.deadlines.top[] | [.company, .days_left]] == [["NullRec",-15],["PkgHigh",4]]'
t "recently expired only" '.expired_last_14_days == 1'
t "days since a new job" '.days_since_new_job == 5'
t "applications sent recently count dated ones only" '.sent_last_7_days == 1 and .sent_last_30_days == 6'
[[ "$(cksum < "$F")" == "$BEFORE" ]] && ok "ledger is not modified" || fail "ledger is not modified"

N="$(bash "$SCRIPTS/status.sh" "$F" --today 2026-01-30 --follow-up-days 25 --top 1)"
jq -e '.follow_up_due.count == 1 and (.unsent.top | length) == 1 and .unsent.count == 2' <<<"$N" >/dev/null \
  && ok "--follow-up-days and --top apply; count stays the full number" || fail "--follow-up-days and --top apply; count stays the full number"

bash "$SCRIPTS/status.sh" "$TMP/none.json" >/dev/null 2>&1; [[ $? -eq 3 ]] && ok "missing ledger exits 3" || fail "missing ledger exits 3"
echo '[1]' > "$TMP/bad.json"
bash "$SCRIPTS/status.sh" "$TMP/bad.json" >/dev/null 2>&1; [[ $? -eq 2 ]] && ok "malformed ledger exits 2" || fail "malformed ledger exits 2"
bash "$SCRIPTS/status.sh" "$F" --top x >/dev/null 2>&1; [[ $? -eq 2 ]] && ok "bad option value exits 2" || fail "bad option value exits 2"
bash "$SCRIPTS/status.sh" "$F" --top >/dev/null 2>&1; [[ $? -eq 2 ]] && ok "option without a value exits 2" || fail "option without a value exits 2"
echo '{"jobs":{}}' > "$TMP/empty.json"
bash "$SCRIPTS/status.sh" "$TMP/empty.json" | jq -e '.total == 0 and .days_since_new_job == null and .next_follow_up_on == null' >/dev/null \
  && ok "empty ledger works" || fail "empty ledger works"

# outreach dates in ledger.sh
L="$TMP/l.json"
bash "$SCRIPTS/ledger.sh" "$L" upsert "$U/x" status=submitted applied_on=2026-01-10 last_contact="Pat Example" last_contact_on=2026-01-12 >/dev/null
jq -e '.jobs[].applied_on == "2026-01-10" and .jobs[].last_contact == "Pat Example"' "$L" >/dev/null && ok "outreach fields are stored" || fail "outreach fields are stored"
for bad in "yesterday" "2026-1-5" "2026-13-01" "2026-02-31" ""; do
  B="$(cksum < "$L")"
  bash "$SCRIPTS/ledger.sh" "$L" upsert "$U/x" follow_up_on="$bad" >/dev/null 2>&1; rc=$?
  [[ $rc -eq 2 && "$(cksum < "$L")" == "$B" ]] && ok "date '$bad' is refused, file unchanged" || fail "date '$bad' is refused, file unchanged (rc=$rc)"
done
bash "$SCRIPTS/ledger.sh" "$L" upsert "$U/x" follow_up_on:=null >/dev/null 2>&1 && ok "a date can be cleared with null" || fail "a date can be cleared with null"
bash "$SCRIPTS/ledger.sh" "$L" upsert "$U/y" status=submitted >/dev/null
jq -e --arg u "$U/y" '.jobs[$u] | has("applied_on") | not' "$L" >/dev/null && ok "a sent date is never invented" || fail "a sent date is never invented"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
