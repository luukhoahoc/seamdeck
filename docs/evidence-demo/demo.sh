#!/usr/bin/env bash
# Offline evidence handoff demo: temp repo only, no push, no branch changes.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BIN="${SEAMDECK_BIN:-$ROOT/target/debug/seamdeck}"
OUT=$(mktemp -d "${TMPDIR:-/tmp}/seamdeck-evidence.XXXXXXXX")
REPO="${1:-$OUT/repo}"

if [[ ! -x "$BIN" ]]; then
  echo "missing $BIN (cargo build -p seamdeck)" >&2
  exit 2
fi

mkdir -- "$REPO"
mkdir -p "$REPO/docs/insights/TX" "$REPO/docs/insights/TY" "$REPO/src"
cd "$REPO"
git init -q -b main
git config user.name demo
git config user.email demo@example.com
printf 'a\n' > src/a.rs
printf '[package]\nname = "demo"\nversion = "0.1.0"\n' > Cargo.toml
git add -A
git commit -qm base
git checkout -qb feat
printf 'a2\n' > src/a.rs
git add -A
git commit -qm work
HEAD="$(git rev-parse HEAD)"

write_topic() {
  local id="$1" commit="$2"
  cat > "docs/insights/$id/insight.json" <<JSON
{"version":1,"topic":"$id","refs":["demo#1"],"brief":{"goal":"demo"},"checks":[{"id":"CHK-$id-01","text":"unit","layer":"be","how":"cargo test","status":"pass","evidence":["https://ci.example.com/run"],"commit":"$commit","checked_at":"2026-12-21T00:00:00+07:00","by":{"kind":"agent"},"covers":["src/**"]}],"open_items":[],"decisions":[]}
JSON
}

write_topic TX "$HEAD"
write_topic TY "$HEAD"

line() {
  local topic="$1" id="$2" commit="$3" result="$4" run_id="$5" evidence="$6"
  printf '{"schema":"seamdeck.evidence/1","source":"ci","run_id":"%s","check":"%s","commit":"%s","result":"%s","covers":["src/**"],"evidence":%s,"run":"grep -q '^a3$' src/a.rs","at":"2026-12-21T00:00:00+07:00","mode":"full"}\n' \
    "$run_id" "$id" "$commit" "$result" "$evidence"
}

gate() {
  local topic="$1" out="$2"
  set +e
  "$BIN" gate --topic "$topic" --base main --mode full --json >"$out"
  local code=$?
  set -e
  printf '%s' "$code"
}

show() {
  python3 - "$1" <<'PY'
import json, sys
v = json.load(open(sys.argv[1]))
print(f"  ok={v['ok']} receipts={v['evidence']['receipts']} rules={[r['rule'] for r in v['violations']]}")
PY
}

expect_ok() {
  python3 - "$1" "$2" <<'PY' || { echo "FAIL $2: $(cat "$1")" >&2; exit 1; }
import json, sys
v = json.load(open(sys.argv[1]))
ok = v["ok"] and v["evidence"]["receipts"] >= int(sys.argv[2])
sys.exit(0 if ok else 1)
PY
}

expect_rule() {
  python3 - "$1" "$2" <<'PY' || { echo "FAIL $3: $(cat "$1")" >&2; exit 1; }
import json, sys
v = json.load(open(sys.argv[1]))
sys.exit(0 if (not v["ok"] and any(x["rule"] == sys.argv[2] for x in v["violations"])) else 1)
PY
}

echo "== A fresh receipt =="
"$BIN" evidence --topic TX --file <(line TX CHK-TX-01 "$HEAD" pass run-1 '["https://ci.example.com/run"]')
"$BIN" gate --topic TX --base main --mode full --json > "$OUT/gate-a.json"
show "$OUT/gate-a.json"
expect_ok "$OUT/gate-a.json" 1 "fresh pass"

echo "== B new commit: old receipt is stale =="
printf 'a3\n' > src/a.rs
git add -A
git commit -qm new
NEW="$(git rev-parse HEAD)"
"$BIN" gate --topic TX --base main --mode full --json > "$OUT/gate-b.json" || true
show "$OUT/gate-b.json"
expect_rule "$OUT/gate-b.json" check.stale "new commit needs a new receipt"
write_topic TX "$NEW"

echo "== C rerun at the new commit, then re-record is a duplicate =="
"$BIN" verify --topic TX --check CHK-TX-01 --source ci --run-id run-2 --covers src/** --evidence https://ci.example.com/run "grep -q '^a3$' src/a.rs"
"$BIN" verify --topic TX --check CHK-TX-01 --source ci --run-id run-2 --covers src/** --evidence https://ci.example.com/run "grep -q '^a3$' src/a.rs"
"$BIN" gate --topic TX --base main --mode full --json > "$OUT/gate-c.json"
show "$OUT/gate-c.json"
expect_ok "$OUT/gate-c.json" 2 "rerun clears stale"

echo "== D missing evidence on a passing receipt =="
write_topic TY "$NEW"
"$BIN" evidence --topic TY --file <(line TY CHK-TY-01 "$NEW" pass run-empty '[]')
"$BIN" gate --topic TY --base main --mode full --json > "$OUT/gate-d.json" || true
show "$OUT/gate-d.json"
expect_rule "$OUT/gate-d.json" evidence.missing "empty evidence blocks"

echo "== E failing receipt contradicts the pass =="
"$BIN" evidence --topic TY --file <(line TY CHK-TY-01 "$NEW" fail run-fail '["https://ci.example.com/fail"]')
"$BIN" gate --topic TY --base main --mode full --json > "$OUT/gate-e.json" || true
show "$OUT/gate-e.json"
expect_rule "$OUT/gate-e.json" evidence.fail "failing receipt blocks"

echo
echo "Handoff: keep guard.json with the receipt, rerun the exact command at the new commit,"
echo "record source/run-id/check/covers/evidence, then run gate again. Old receipts stay;"
echo "do not copy a pass over a new commit."