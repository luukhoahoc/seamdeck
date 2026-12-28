---
name: seamdeck-ship
description: Use when asked to ship, implement or finish an issue in a repo with docs/insights/. Picks a level, follows the topic's flow, verifies checks, gets an independent review, and passes seamdeck gate before saying done.
---

# seamdeck-ship

The loop for one issue: level, spec, build, verify, review, gate. The repo's
`docs/insights/<topic>/insight.json` is the source of truth; the tools below read and write it,
validated, so you never paste context or invent status. File rules: skill `insight-files`.

`seamdeck prompt --ref <ref>` (or the MCP prompt `seamdeck_ship`) prints the same steps filled in
for one issue; "Ship with agent" in the seamdeck Issue drawer puts that text in your composer.

## Pick the level first

Judge the behaviour that changes, not the file it is in. Tell the user the level and why, in one line.

| Level | When | What it takes |
|---|---|---|
| Quick | Small, clear, easy to undo (a typo, a comment, a wording fix) | No topic. Do it, prove it, report what you ran |
| Standard | Several parts, or any change to how permissions, sign-in, money or stored data behave | Spec, build, verify, review |
| Full | A new direction, several modules, or a part that may not work | Also a plan, and the riskiest part built and shown first |

Standard and Full: create the topic, then `seamdeck_record_flow` (`action: level`, with the reason).

## Follow the flow

`seamdeck_context`, `seamdeck_gate` and `seamdeck flow` return `flow`: the current `step`, whose
`turn` it is, and what is `missing`. Core works the step out from the file and git; you never set it.

| `flow.turn` | Do |
|---|---|
| `agent` | The work of `flow.step`, only that step, then `seamdeck_gate` and read `flow` again |
| `human` | Show what the step asks approval for, ask yes or no, stop. On a yes: `action: approve` with `gate`, their exact words in `quote`, and `flow.subject` as it was when you showed it |
| `other_agent` | Start a fresh subagent to review (below) |
| `nobody` | Done. Report the result and what is still open |

Never approve for the user. Changing the brief, or what a check means, voids their approval, so ask
first. Quotes and findings are committed: keep private words out of them.

### Review by a fresh subagent

A session that built the work or recorded a check on the topic cannot review it.

1. Commit, then start a subagent with a fresh context, not a copy of your conversation. Give it the
   topic, the directory and the commit, but not your opinion of the work.
2. The subagent reads the brief, the checks and the diff, runs what it needs and fixes nothing. It
   records the result itself: `action: review`, `verdict` `pass` or `changes`, `findings`, `commit`,
   `evidence`. On Claude Code and Hermes, where a subagent has no session id of its own, it also
   passes `subagent` with a name for itself.
3. `changes` puts the topic back at `build`, and it is your turn: fix, verify, commit, then start
   another fresh subagent. The reviewer who asked for changes cannot pass them.
4. After 3 reviews with findings still open, stop and tell the user. If you cannot start a subagent,
   ask the user to open a new session.

A topic without `delivery` has no flow: `flow` is null, and the steps below are all there is.

## Steps

1. **Context.** `seamdeck_map` first when you do not know the repo yet (modules, entry files,
   where tests live; `module` for one module's files), instead of crawling folders. Then
   `seamdeck_context` (topic, ref, or nothing to match the current branch). Read the
   brief, decisions in force, open items and checks before you touch code. `topic: null` means
   no topic: for Standard or Full, create one from the issue (skill `insight-files`), one check per
   acceptance criterion, with `covers` (and `automated` when a test proves it: the test file,
   suite or class in full), then `seamdeck validate`.
2. **Ask, do not guess.** Anything only a person can settle: `seamdeck_record_open_item`
   (`action: add`, `kind` question/assumption/blocker/risk, `owner`, `blocks` the checks it
   stops). Then ask. When the answer comes: `action: resolve` with the resolution; if it is a
   choice, pass `decision` + `why` so it is recorded as a decision in the same write. Anything
   else the user settles: `seamdeck_record_decision`.
3. **Work.** What the brief asks, nothing more. Keep `covers` of the checks true to the files
   you touch; add a check when you touch something no check proves.
4. **Verify.** Commit first. Then for each check that covers your change run its test through
   `seamdeck verify --topic T --check CHK-T-01 --covers '<globs>' --evidence URL "<command>"`, which
   keeps a receipt for that commit and exits 1 when the test fails, and record `pass`/`fail` with
   `seamdeck_record_check` (an http(s) evidence link and `git rev-parse HEAD`). A check done by
   hand takes a line imported with `seamdeck evidence --topic T --file F` (`seamdeck.evidence/1`).
   Where CI writes a JUnit or CTRF report, it records those checks itself and runs no command:
   `seamdeck verify --topic T --junit FILE --commit SHA --evidence URL`.
   Reading code is not a pass. QC checks (`layer: qc`) are QC's; leave them.
5. **Gate.** `seamdeck_gate` (or `seamdeck gate`; exit 0 ok, 1 violations, 2 usage). Every
   violation carries a `fix`; do it and run the gate again until `ok` is true. Do not say you are
   done, and do not open the MR, before that. Mode `lite` between steps, `full` (default) at the end.
6. **MR.** Name the ref in the description and paste `seamdeck export --topic <T> --format mr`.
   `seamdeck gate --description FILE` checks the ref is named.

Do not push, merge, or post to the tracker unless the user asks.

## What the gate checks (exactly, nothing about taste)

| Rule | lite | full |
|---|---|---|
| `file.invalid`: a topic file does not validate | ✗ | ✗ |
| `check.removed`: a check id vanished since the base | ✗ | ✗ |
| `open.blocker`: an open blocker | ✗ | ✗ |
| `check.fail`: a non-QC check is `fail` | ✗ | ✗ |
| `mr.ref`: the description names no ref (only with a description) | ✗ | ✗ |
| `diff.uncovered`: a changed file no check `covers` | ! | ✗ |
| `check.stale`: a check covering the diff changed since its commit | ! | ✗ |
| `check.unverified`: a non-QC check covering the diff is `not_verified` | | ✗ |
| `evidence.fail`: a receipt at the check's commit failed (any exit but 0 or 2) | ✗ | ✗ |
| `evidence.unproven`: a non-QC `pass` covering the diff has no receipt at its commit | ! | ✗ |
| `evidence.blocked`, `evidence.missing` (no evidence URL), `evidence.missing_scope` | ! | ✗ |
| `coverage.unknown`: no check has `covers` | ! | ✗ (if the diff is not empty) |
| `open.item`: an open question/assumption/risk | ! | ! |
| `delivery.*` before the build: spec, direction, plan or proof is missing or not approved | ✗ | ✗ |
| `delivery.*` after it: the review or the final approval is missing, or findings are open | | ✗ |
| `delivery.review_stale`: a covered file changed since the review | | ✗ |

The `delivery.*` rules only run on a topic that has `delivery`.

✗ violation, ! warning. The diff is everything since the merge base with the base branch,
committed or not, plus untracked files; `docs/**`, Markdown and lockfiles are left out
(`--ignore GLOB` for more).
