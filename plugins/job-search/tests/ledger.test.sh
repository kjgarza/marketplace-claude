#!/usr/bin/env bash
# Tests for skills/job-search/scripts/ledger.sh. Synthetic data only, in a temp dir.
# Run: bash plugins/job-search/tests/ledger.test.sh   (needs bash and jq)
set -uo pipefail

LEDGER="$(cd "$(dirname "${BASH_SOURCE[0]}")/../skills/job-search/scripts" && pwd)/ledger.sh"
TMP="$(mktemp -d)"
trap 'trash "$TMP" 2>/dev/null || true' EXIT
F="$TMP/leads/pipeline.json"
A="https://jobs.example.test/a"
B="https://jobs.example.test/b"

PASS=0; FAIL=0
ok()   { PASS=$((PASS + 1)); echo "ok   $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL $1"; }
check() { # check <name> <command...>: passes when the command succeeds
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then ok "$name"; else fail "$name"; fi
}
field() { jq -r --arg u "$1" ".jobs[\$u].$2" "$F"; }

# create
bash "$LEDGER" "$F" init >/dev/null
check "init creates ledger with empty jobs" jq -e '.jobs == {} and has("updated")' "$F"
bash "$LEDGER" "$TMP/auto/pipeline.json" upsert "$A" company=Acme >/dev/null
check "upsert creates a missing ledger (and its directory)" test -f "$TMP/auto/pipeline.json"

# add
bash "$LEDGER" "$F" upsert "$A" company=Acme role="Staff Engineer" score:=82 status=scored >/dev/null
[[ "$(field "$A" company)" == "Acme" && "$(field "$A" score)" == "82" ]] && ok "add stores string and JSON fields" || fail "add stores string and JSON fields"
[[ "$(field "$A" status)" == "scored" ]] && ok "add keeps requested status" || fail "add keeps requested status"
bash "$LEDGER" "$F" upsert "$B" company=Beta >/dev/null
[[ "$(field "$B" status)" == "discovered" ]] && ok "new job defaults to discovered" || fail "new job defaults to discovered"

# dedup
[[ "$(bash "$LEDGER" "$F" known "$A" "https://jobs.example.test/zzz")" == "$A" ]] && ok "known prints only URLs already present" || fail "known prints only URLs already present"
bash "$LEDGER" "$F" upsert "$A" score:=85 >/dev/null
[[ "$(jq '.jobs | length' "$F")" == "2" ]] && ok "upsert of a known URL does not add a duplicate" || fail "upsert of a known URL does not add a duplicate"
bash "$LEDGER" "$TMP/missing.json" known "$A" >/dev/null 2>&1; rc=$?
[[ $rc -eq 3 ]] && ok "known on a missing ledger exits 3" || fail "known on a missing ledger exits 3 (got $rc)"

# no status regression
bash "$LEDGER" "$F" upsert "$A" status=prepared >/dev/null
bash "$LEDGER" "$F" upsert "$A" status=scored score:=60 >/dev/null 2>&1
[[ "$(field "$A" status)" == "prepared" ]] && ok "rescore does not move prepared back to scored" || fail "rescore does not move prepared back to scored"
[[ "$(field "$A" score)" == "60" ]] && ok "other fields still update when status is kept" || fail "other fields still update when status is kept"
bash "$LEDGER" "$F" upsert "$A" status=submitted >/dev/null
bash "$LEDGER" "$F" upsert "$A" status=prepared >/dev/null 2>&1
[[ "$(field "$A" status)" == "submitted" ]] && ok "submitted is not overwritten by prepared" || fail "submitted is not overwritten by prepared"
bash "$LEDGER" "$F" upsert "$A" status=passed >/dev/null
bash "$LEDGER" "$F" upsert "$A" status=scored >/dev/null 2>&1
[[ "$(field "$A" status)" == "passed" ]] && ok "passed is not overwritten by scored" || fail "passed is not overwritten by scored"
# reopening passed/expired, later stages stay forward-only
C="https://jobs.example.test/c"; D="https://jobs.example.test/d"; E="https://jobs.example.test/e"
trans() { # trans <url> <from> <to> <expected> <name>
  bash "$LEDGER" "$F" upsert "$1" status="$2" >/dev/null 2>&1
  bash "$LEDGER" "$F" upsert "$1" status="$3" >/dev/null 2>&1
  [[ "$(field "$1" status)" == "$4" ]] && ok "$5" || fail "$5 (got $(field "$1" status))"
}
trans "$C" passed submitted submitted "passed -> submitted is allowed"
trans "$D" passed prepared prepared "passed -> prepared is allowed"
trans "$E" expired submitted submitted "expired -> submitted is allowed"
trans "$C/2" passed scored passed "passed -> scored is refused"
trans "$C/3" passed discovered passed "passed -> discovered is refused"
trans "$C/4" submitted scored submitted "submitted -> scored is refused"
trans "$C/5" rejected submitted rejected "rejected -> submitted is refused"
trans "$C/6" offer interviewing offer "offer -> interviewing is refused"
trans "$C/7" interviewing submitted interviewing "interviewing -> submitted is refused"
trans "$C/8" prepared preparing prepared "prepared -> preparing is refused"
trans "$C/9" interviewing offer offer "interviewing -> offer still moves forward"
bash "$LEDGER" "$F" upsert "$B" status=nonsense >/dev/null 2>&1; rc=$?
[[ $rc -eq 2 && "$(field "$B" status)" == "discovered" ]] && ok "unknown status is rejected" || fail "unknown status is rejected"

# unknown fields preserved
UF="$TMP/unknown.json"
cat > "$UF" <<JSON
{"\$schema_note":"n","updated":"2020-01-01","stray_top_level":{"keep":true},
 "jobs":{"$A":{"company":"Acme","status":"scored","custom_field":{"nested":[1,2]},"notes":"keep me"},
         "$B":{"company":"Beta","status":"approved"}}}
JSON
bash "$LEDGER" "$UF" upsert "$A" score:=90 contacts:='[{"name":"Pat Example"}]' >/dev/null
check "unknown job field preserved" jq -e --arg u "$A" '.jobs[$u].custom_field.nested == [1,2] and .jobs[$u].notes == "keep me"' "$UF"
check "unknown top-level key preserved" jq -e '.stray_top_level.keep == true' "$UF"
check "other job untouched" jq -e --arg u "$B" '.jobs[$u] == {"company":"Beta","status":"approved"}' "$UF"
check "contacts set as JSON" jq -e --arg u "$A" '.jobs[$u].contacts[0].name == "Pat Example"' "$UF"
check "backup written" test -f "$UF.bak"
check "backup holds the previous ledger" jq -e --arg u "$A" '(.jobs[$u] | has("score") | not)' "$UF.bak"

# keys that are not URLs
RF="$TMP/recruiter.json"
echo '{"jobs":{"recruiter:acme":{"company":"Acme","status":"discovered"}}}' > "$RF"
bash "$LEDGER" "$RF" upsert "recruiter:acme" status=submitted >/dev/null 2>&1
check "an existing non-URL key can be updated" jq -e '.jobs["recruiter:acme"].status == "submitted"' "$RF"
bash "$LEDGER" "$RF" upsert "recruiter:new" status=submitted >/dev/null 2>&1; rc=$?
[[ $rc -eq 2 && "$(jq '.jobs | length' "$RF")" == "1" ]] && ok "a new non-URL key is refused" || fail "a new non-URL key is refused"

# malformed file untouched
MF="$TMP/bad.json"
printf '{"jobs": {"%s": ' "$A" > "$MF"
BEFORE="$(cksum < "$MF")"
bash "$LEDGER" "$MF" upsert "$B" company=Beta >/dev/null 2>"$TMP/err"; rc=$?
[[ $rc -eq 2 && "$(cksum < "$MF")" == "$BEFORE" && ! -e "$MF.bak" ]] && ok "malformed JSON: exit 2, file unchanged, no backup" || fail "malformed JSON: exit 2, file unchanged, no backup (rc=$rc)"
grep -q "not a valid ledger" "$TMP/err" && ok "malformed JSON: clear error" || fail "malformed JSON: clear error"
echo '[1,2]' > "$MF"; BEFORE="$(cksum < "$MF")"
bash "$LEDGER" "$MF" upsert "$B" company=Beta >/dev/null 2>&1; rc=$?
[[ $rc -eq 2 && "$(cksum < "$MF")" == "$BEFORE" ]] && ok "valid JSON without jobs object is refused unchanged" || fail "valid JSON without jobs object is refused unchanged"
bash "$LEDGER" "$MF" init >/dev/null 2>&1; rc=$?
[[ $rc -eq 2 && "$(cksum < "$MF")" == "$BEFORE" ]] && ok "init refuses a malformed existing file" || fail "init refuses a malformed existing file"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
