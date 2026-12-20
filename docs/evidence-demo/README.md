# Evidence handoff (no UI, no memory)

A receipt is evidence that a check ran at a commit; it is not a verdict. The gate reads receipts,
never runs the check, and prints what to rerun. This demo is offline and touches only a temp repo.

## One handoff, from a fresh checkout

1. Validate the topic and the guard:

   ```sh
   seamdeck validate docs/insights/TX/insight.json
   seamdeck guards --topic TX
   ```

2. Record the run with its real commit, scope, source and evidence URL:

   ```sh
   seamdeck verify --topic TX \
     --check CHK-TX-01 \
     --source ci \
     --run-id run-1 \
     --covers src/** \
     --evidence https://ci.example.com/run \
     'cargo test -p seamdeck-core --test evidence'
   ```

   Same `source/run_id/check/commit/covers/evidence/exit` is a duplicate, not a new receipt.
   `covers` must list every file the result depends on; a file outside the scope is not assumed
   covered.

3. Read the gate, not the log:

   ```sh
   seamdeck gate --topic TX --base main --mode full --json
   ```

   `ok: true` and `rerun: []` means the checked commit is still the head for the covered files.
   On a new commit the old receipt stays stale; rerun and record a new receipt with the new
   commit. On `evidence.missing`/`evidence.fail`, rerun, fix the cause, and record the real
   verdict. Do not copy an old pass over a new commit.

4. If a line is invalid, `seamdeck evidence` writes nothing and exits non-zero. Unknown scope,
   a non-http(s) evidence URL, a bad commit id, or a wrong field type is a hard error.

## What the gate checks (and does not)

- Reads `docs/insights/<topic>/guard.json`; runs no command and changes no branch.
- Full mode: `check.fail`, `check.stale`, `check.unverified`, `diff.uncovered`,
  `coverage.unknown`, `evidence.fail`, `evidence.missing` block.
- `evidence.fail`: a failing receipt (exit 1) at the check's commit contradicts a pass.
- `evidence.blocked`: a blocked receipt (exit 2) at the check's commit; full blocks, lite warns.
- `evidence.missing`: a passing receipt at the check's commit has no evidence URL.
- `evidence.missing_scope`: a pass has no commit or covers, so its scope is unknown.
- Lite mode only reports what is already broken; it is not a full verdict.
- Receipts are append-only. They do not repair, delete, or reinterpret an old receipt.

## Demo

```sh
./demo.sh
```

The script builds nothing (use an existing `target/debug/seamdeck` or set `SEAMDECK_BIN`), creates
a new temporary repository (an optional path must not already exist), and shows: a fresh pass, a stale receipt on a new commit, a rerun
that clears it, an idempotent re-record, a missing-evidence receipt, and a failing receipt that
contradicts the pass.

## Limits

- The receipt is a claim by the runner; the gate does not re-execute it. CI should record the real
  command output/exit and an artifact URL.
- Scope is explicit. If a check depends on a file outside `covers`, add it or add a check that
  covers it; the gate does not infer dependencies.
- This is a local JSONL handoff, not a CI artifact exchange yet. No secrets and no raw logs in
  `run`, `evidence`, or the receipt; put the artifact URL, not credentials.
- No push, release, issue tracker change, or global hook. This does not block merges by itself;
  wire `seamdeck gate` into the ship process when sếp decides.