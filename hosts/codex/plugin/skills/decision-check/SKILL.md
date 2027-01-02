---
name: decision-check
description: Review a diff for contradictions with verified Compound decisions active on the target checkout.
---

# Decision check

1. Pin the target and head revisions. Use a checkout of the target when asking what rules were in force there. List changed paths with `git diff --name-only <base> <head>`. Do not modify either branch or record anything during review.
2. Ask `seamdeck why -- <paths>` in groups of up to eight paths. Open a cited ID with `seamdeck show <id>`; use `--json` only when you need the complete record. If the read is truncated, narrow the group and repeat. Use `seamdeck arch <module>` for a decision that reaches across modules.
3. Check the diff against each verified rule's scope, exception and evidence. A matching file is not a contradiction. A candidate, a stale or conflicting rule, or a record from a different target is not an active restriction.
4. Report only contradictions you can point to in the diff: record ID, applicable rule, and exact file and line. If checkout or evidence was unavailable, say what was not checked. Reading this skill is not approval to change a record or ship the diff.
