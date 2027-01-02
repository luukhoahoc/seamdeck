# Seamdeck overview

Seamdeck helps a developer or agent find the code and the decisions behind it. It is a tool for the agent you already use. It does not run agents, own tracker status, authorize a release, or replace a project's review process.

The ledger of topics, checks and gates ended with 0.10.1; see the [v0.10.1 overview](https://github.com/LuuKhoaHoc/seamdeck/blob/v0.10.1/docs/overview.md) if you still use it. Start with the [README](../README.md).

## Three views of the same repository

| Layer | What it shows | What it does not know |
|---|---|---|
| Graphify | Source links, co-change history, and a bounded route with reasons for its edges. | A history match is not proof of a dependency. Dynamic behavior and unresolved imports may be absent. |
| Archify | Structural communities, module boundaries, layers, fan-in/out, cycles and related verified decisions. | It cannot infer an unrecorded business policy or prove runtime behavior. |
| Compound | Decisions and lessons with provenance, anchored to a checkout, with a history of replacements. | An agent assertion, a cache hit, or an old test is not verification. |

CLI and MCP share the Rust model. The Insight page shows where the tracker and the code disagree; its notes add Timeline, Architecture, Graph, Path and Needs refresh. Its graph response is the same bounded answer an agent reads. Structural navigation is available on demand; the default ship prompt does not suggest it.

## Read, verify the work, then keep only what matters

1. Read the issue and the repository's rules. Use `seamdeck arch` for multi-module context; use `seamdeck why <file>` or `seamdeck path <from> <to>` when navigating source. Verify suggestions by reading the cited code.
2. Verify the change through the repository's normal checks and review process. Record nothing if the task taught no reusable lesson.
3. A useful lesson names what to do, why code alone would not explain it, where it applies, an exception, evidence and one or more anchors. The writer rejects a bare restatement of an import when it can verify that link in source. `seamdeck record <draft.json>` adds a candidate under `docs/why/`. A replacement points to the previous ID rather than rewriting it.
4. `seamdeck refresh` lists claims needing review. `seamdeck show <id>` shows the record's source and current status, including historical records. Migrate the older format separately with `seamdeck migrate`, which previews without deleting files.

## Trust and drift

- An ordinary agent write creates a candidate. Default `why` reads verified records first, then candidate IDs marked unverified, without the candidate's prose.
- An attestation is scoped to committed anchor bytes and only counts after the matching record is published on the remote default branch. Its text is hashed at review, so a later edit sends it back for review; the hash is not a signature. Missing anchors, edits, reverts and conflicting published claims can keep a record out of the default answer. The result means the known evidence still matches, not that Seamdeck can prove all business rules are true.
- Project selection is explicit. The UI can read where allowed; a read-only host cannot record. Cleanup of old files is separate from the panel, bound to the reviewed inventory of one checkout. Tracker writes and publication remain separate decisions.

## Implementation

The Rust core serves the CLI, stdio MCP and local RPC. Host bridges share the React view. `seamdeck serve` provides the local socket used by supported adapters; `seamdeck web` uses a token on loopback. The 0.10 ledger (topics, checks and the gate) has been removed; `seamdeck migrate` still lists its old files.
