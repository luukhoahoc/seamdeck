# Seamdeck overview

Seamdeck keeps what a piece of work must satisfy, and what proves it, in the repository next to the code. A coding agent reads that record when it starts, writes to it as it works, and is checked against it before it says the work is done. A person reads the same record.

It is a plugin for the agent you already use. It does not run agents, replace your issue tracker or remember your preferences.

The [README](../README.md) covers installing and first commands. This page explains the model behind them. The specifications in [`docs/spec/`](spec/) are written in Vietnamese.

## One topic, one file

A **topic** is one piece of work. It lives in `docs/insights/<folder>/insight.json` and is committed, reviewed and reverted like code.

```json
{
  "version": 1,
  "topic": "RL",
  "refs": ["demo#12"],
  "brief": { "goal": "Stop password guessing on login without locking honest users out." },
  "checks": [
    {
      "id": "CHK-RL-01",
      "text": "The 5th failed login in 10 minutes locks the account for 15 minutes.",
      "layer": "be",
      "how": "API test",
      "status": "not_verified",
      "evidence": [],
      "covers": ["src/auth/**", "tests/auth/**"],
      "automated": "tests/auth/lockout.test.ts"
    }
  ],
  "open_items": [],
  "decisions": []
}
```

| Part | Holds |
|---|---|
| `brief` | The goal, and optionally what is in and out of scope and who it affects |
| `checks` | Claims that can be true or false. Ids are stable: retire a check, never delete it |
| `open_items` | Questions, assumptions, blockers and risks, each with an owner |
| `decisions` | What was settled, why, by whom. Append-only: a new one supersedes an old one |
| `refs` | Tracker references, so a branch or an issue can find its topic |

A check's `covers` globs say which files it is about. That is how a diff is matched to checks. The full shape is in [`schema/insight.schema.json`](../schema/insight.schema.json).

`seamdeck init` also writes `docs/insights/base.json` and `MAP.md`, a short map of the repository that an agent can read before exploring.

## The loop

1. **Read.** `seamdeck_map` for the repository, `seamdeck_context` for the topic the current branch belongs to.
2. **Record.** Decisions, check verdicts, open items and the places a decision touches, through the `seamdeck_record_*` tools.
3. **Prove.** `seamdeck verify` runs one command and keeps a receipt, or reads a JUnit or CTRF report. `seamdeck evidence` imports receipts made elsewhere. Receipts are appended to `guard.json`.
4. **Gate.** `seamdeck gate` compares the branch with its base and the topic. It reads; it never runs your tests. Exit `0` ok, `1` violations, `2` usage or Git error.
5. **Hand over.** `seamdeck export` prints the check table for a review or for QA, and the UI shows the same record.

## What the gate judges

Only what a machine can decide from the repository and Git. Matters of taste belong to skills.

`--mode full` (the default) asks for proof that covers the diff. `--mode lite` asks only whether something is already broken.

| Rule | It means | lite | full |
|---|---|---|---|
| `file.invalid` | A topic file does not validate | fails | fails |
| `check.removed` | A check id that exists on the base is gone | fails | fails |
| `open.blocker` | A blocker is still open | fails | fails |
| `check.fail` | A check failed (QC checks excepted) | fails | fails |
| `evidence.fail` | A failing receipt contradicts a `pass` | fails | fails |
| `check.stale` | Covered files changed after the verdict | warns | fails if the check covers the diff, else warns |
| `check.unverified` | A check covering the diff was never verified | not reported | fails |
| `diff.uncovered` | No check covers some changed files | warns | fails |
| `coverage.unknown` | No check of the topic has `covers` | warns | fails if files changed |
| `evidence.unproven`, `evidence.blocked`, `evidence.missing`, `evidence.missing_scope` | A `pass` without a usable receipt | warns | fails |
| `affects.todo`, `affects.undeclared` | A place a decision touches is not dealt with | warns | fails |

Docs, markdown and lockfiles are left out of the diff. A topic that follows a project flow also gets `delivery.*` rules for missing approvals and review.

## Who proves a pass

A `pass` is only as good as whoever stands behind it, so the gate and the UI label each one:

| Label | Behind it |
|---|---|
| `ci` | A test report recorded with `verify --junit` or `--ctrf` |
| `run` | A command Seamdeck ran |
| `person` | A person recorded the verdict |
| `claimed` | Only the author's word |
| `contradicted` | A recorded run failed |

## Project flow

Work that is more than a quick fix can follow a flow. **Standard** asks a person to approve the direction and the result, with a review by a session that did not build the work. **Full** also asks for an approved plan, a proof of the riskiest part before the rest is built, and a record of the release. The current step is computed from the record and Git, never stored. `seamdeck flow --topic <id>` shows it.

## How it is built

One Rust core holds the logic. Everything else is a thin way in.

| Part | Role |
|---|---|
| `crates/core` | Types, validation, gate, flow, receipts, reports, tracker reads and guarded writes |
| `crates/cli` | The `seamdeck` binary |
| `crates/mcp` | The MCP server over stdio (`seamdeck mcp`) |
| `schema/` | JSON Schema and TypeScript types generated from the Rust types |
| `ui/` | The one UI, shared by every host that can show it |
| `hosts/` | Packaging and adapters for each agent app and editor |

Hosts that cannot use stdio share `seamdeck serve`, one local JSON-RPC server per user. `seamdeck web` opens the UI in a browser on `127.0.0.1` with a one-run token.

## Trust and limits

- The record is a trace, not a lock. Anyone who can edit the repository can edit it.
- Receipts and reports are not signed. A report proves as much as whoever wrote it, so record it in the job that ran the tests.
- A receipt shows that a run was recorded, not that the test was meaningful.
- Writing to a tracker is off until you turn it on for a host.
- Release builds cover Linux x86_64, macOS on Apple Silicon and Windows x64 (preview).

## Where next

- [README](../README.md): install, commands, hosts
- [Installing with an agent](INSTALL_AGENT.md)
- [Contributing](../CONTRIBUTING.md)
- [Specifications](spec/) (Vietnamese)
