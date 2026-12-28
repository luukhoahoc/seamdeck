---
name: insight-files
description: Use when writing or editing docs/insights/<topic>/insight.json. Keeps check ids stable, evidence real, and validates with seamdeck before commit.
---

# insight-files

An insight file is the trust ledger of one unit of work: what the agent understood (brief),
what is proven and by what (checks), what is still waiting on someone (open items), what was
decided (decisions). It is committed to the repo and read by people, other agents and CI.

Location: `docs/insights/<dir>/insight.json` (+ optional `diagrams/*.mmd` and `charts/`). One topic per issue/epic.
The exact shape is the JSON Schema `schema/insight.schema.json` (generated, do not guess fields).

## With the seamdeck MCP server

If the tools `seamdeck_map`, `seamdeck_context`, `seamdeck_record_decision`, `seamdeck_record_check`,
`seamdeck_record_open_item`, `seamdeck_record_affect`, `seamdeck_record_flow` and `seamdeck_gate` are available, prefer them over editing the file by hand. Call
`seamdeck_map` before you list folders or grep to find your way: it gives the modules, entry
files, where tests and docs live, in a few hundred tokens; pass `module` for one module's files.
`docs/insights/base.json` and `MAP.md` are written by `seamdeck init`; do not edit them by hand
except a module's `purpose` and the `ignore` list. Call `seamdeck_context` at the start of a task (and after
switching branch) instead of asking the user to paste context; record what the user settles with
`seamdeck_record_decision` (to change a decision, record a new one with `supersedes`); record a
verdict with `seamdeck_record_check` after you verified a check (evidence link + commit); record
what only a person can answer with `seamdeck_record_open_item` instead of guessing; run
`seamdeck_gate` before you say the work is done (skill `seamdeck-ship`). Each
write is validated first and refused as a whole when it would break the file. Keep user
preferences out of insight files; they belong to your own memory.

## Shape (version 1)

```json
{
  "version": 1,
  "topic": "EF",
  "refs": ["crm#12", "app!1500"],
  "brief": { "goal": "...", "in_scope": ["..."], "out_of_scope": ["..."], "sources": ["https://..."] },
  "checks": [
    {
      "id": "CHK-EF-01", "text": "One thing that must be true.", "layer": "be", "how": "API",
      "status": "pass", "evidence": ["https://..."], "checked_at": "2026-12-08T10:15:00+07:00",
      "commit": "3f2a9c1", "by": { "kind": "agent", "harness": "claude-code", "session": "..." },
      "covers": ["apps/crm/src/partner/**"]
    }
  ],
  "open_items": [
    { "id": "OI-01", "kind": "blocker", "text": "...", "owner": "BE", "blocks": ["CHK-EF-02"], "status": "open" }
  ],
  "decisions": [
    { "id": "D-01", "decision": "...", "why": "...", "by": { "kind": "human", "name": "PO" }, "at": "2026-12-07" }
  ]
}
```

## Writing for people (language, flows, affects)

`seamdeck_context` returns `language` and `writing`: write every human-readable field in that
language and set `language` (`vi`, `en` or `zh`) on a topic you create. Readers are developers and
their agents.

- Short sentences. Line 1 is the conclusion or the question; details go on the following lines.
- `how`: 2 to 5 numbered lines (`\n` between them).
- A business decision needs a link in `sources`, or the person's exact words in `quote`.
- `affects` lists every other place the decision touches. Search every reader and writer of the same
  data or component before you write it. `synced` names the check, `not_affected` gives the reason,
  `todo` blocks the gate. `[]` means you searched and found nothing. Use `seamdeck_record_affect`.
- `flows` show what happens step by step on screen. A feature has a `main` flow and `error` flows.
  A bug has a `broken` flow (`"broken": true` on the failing step) and a `fixed` flow.

```json
"language": "vi",
"flows": [{ "title": "Tạo đơn hàng", "kind": "main", "steps": [
  { "screen": "Danh sách đơn hàng", "action": "Bấm Thêm đơn", "result": "Mở form tạo đơn" } ] }],
"decisions": [{ "id": "D-01", "decision": "...", "why": "...", "quote": "...", "at": "2026-12-07",
  "by": { "kind": "human", "name": "PO" },
  "affects": [{ "place": "Báo cáo đơn hàng", "status": "todo", "paths": ["src/reports/**"] }] }]
```

`seamdeck_context` also returns `related_decisions`: decisions of other topics about the files you
pass in `files` (default: what the branch changed). Read them before you change those files.

## Project flow (`delivery`)

`delivery` holds the level, the plan, the approvals, the review and the release of a topic. Write it
only through `seamdeck_record_flow` (or `seamdeck flow --topic T --record JSON`), never by hand: an
approval is tied to a hash of what the person saw, and `builders` lists every session that recorded a
check. A topic without `delivery` stays valid and has no flow. Steps and review: skill `seamdeck-ship`.

## Charts

Numbers, trends and quick pictures live in `charts/`, not only in prose:

- create `charts/<name>.mmd`: `xychart-beta` for a bar or line trend, `pie` for shares, `flowchart` for a flow or state. Keep it small; one chart per idea.
- if a tool only exports an image, put that PNG/SVG in `charts/` as well; `.mmd` is preferred because it stays text and diffs cleanly.
- do not duplicate `diagrams/` (flows and states), and do not put chart binaries or links into `insight.json`; the Charts tab reads `charts/` directly.
- a chart is not check evidence: keep `checks[].evidence` pointing at the real run, log or upload.

## Rules that matter

1. **Never change or reuse a check id.** `CHK-<TOPIC>-NN`, the topic part equals `topic`.
   Do not renumber, do not regenerate the file from scratch. To drop a check keep it and set
   `"retired": true`. Never delete the object, never put different text under an old id.
2. **Edit, do not rewrite.** Open the existing file, change what the work changed, keep every
   other check as it is. New checks get the next free number.
3. **One check = one thing provable pass/fail**, usually one per acceptance criterion. No steps,
   no preconditions, no test-case scripts (screen behaviour belongs in `flows`). Repeatable checks point at the automated test in `automated`: its file, suite or class in full, so `seamdeck verify --junit` can record it.
4. **`status`** is `not_verified` (default), `pass` or `fail`. `pass`/`fail` require all of:
   at least one `evidence` URL (http/https), `checked_at` (RFC 3339 date-time or `YYYY-MM-DD`), `by.kind` (`agent` or `human`).
   A result inferred only from reading code is not `pass`.
5. **No `blocked` status.** A check that cannot be verified stays `not_verified` and an open item
   with an `owner` lists it in `blocks`.
6. **No QC verdict in this file.** QC results come back as tracker comments; never invent a `qc` field.
7. **`covers`** = repo-relative globs the check proves (`src/export/**`). No leading `/`, no `..`.
   If you do not know, leave it out: missing means "unknown", not "everything".
8. **Open items** need `kind` (question, assumption, blocker, risk) and `owner`. `resolved` needs a
   `resolution`. **Decisions** are append-only: to change one, add a new decision with `supersedes`.
9. **Omit, never `null`.** An optional field you do not have is left out of the file; `null` is an error.
10. **Unknown fields are warnings**, not errors (a newer `version` is read with a warning too), but
    do not invent fields: the tool ignores them. `decisions[].by` has the same shape as `check.by`.
11. Evidence is a link (CI run, screenshot upload, log). Do not commit binaries into the repo.

## Before every commit

```sh
seamdeck validate                    # all docs/insights/*/insight.json
seamdeck validate --against HEAD     # fails if a CHK id vanished or was reused for other text
```

Fix every error it prints (each has file, JSON pointer and rule id) before committing. If
`--against` reports a vanished id, restore that check and mark it `"retired": true` instead.
If `seamdeck` is not installed: `pipx install seamdeck` or download the binary from the GitHub Releases page.
