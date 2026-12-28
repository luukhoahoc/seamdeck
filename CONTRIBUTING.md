# Contributing to Seamdeck

Thanks for helping. For anything larger than a fix, open an [issue](https://github.com/LuuKhoaHoc/seamdeck/issues) first so we can agree on the shape.

Read the [overview](docs/overview.md) before changing behaviour. Three limits decide most feature requests:

- Seamdeck is a plugin for existing agents. It does not run or schedule them.
- It holds the truth about a topic in the repository. Personal preferences and agent memory stay out.
- The core judges only what a machine can decide from the repository, Git and the tracker. Judgement of quality or style belongs to a skill.

## Set up

You need Git, Rust stable, Node.js 22, the pnpm version pinned in `ui/package.json` and Python 3.

```sh
git clone https://github.com/LuuKhoaHoc/seamdeck
cd seamdeck
cargo build
pnpm -C ui install --frozen-lockfile
pnpm -C ui build
target/debug/seamdeck validate fixtures/insight-demo   # exits 1: one topic is broken on purpose
target/debug/seamdeck web --ui ui/dist                 # prints a local URL
```

## Before you open a pull request

Run what CI runs for the area you touched.

| You changed | Run |
|---|---|
| Rust | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --workspace --locked` |
| A type in `crates/core/src/model.rs` | `cargo run -- schema`, then commit `schema/` |
| `ui/` | `pnpm -C ui lint && pnpm -C ui typecheck && pnpm -C ui test && pnpm -C ui build` |
| `hosts/vscode/` | `npm --prefix hosts/vscode ci --ignore-scripts`, then `npm --prefix hosts/vscode run check && npm --prefix hosts/vscode test` |
| `hosts/openchamber/` | `npm --prefix hosts/openchamber run check && npm --prefix hosts/openchamber test` |
| `hosts/hermes/` | `cargo build`, `pnpm -C ui build`, then `python3 test/hermes-bridge.py target/debug/seamdeck` (needs FastAPI and httpx; CI does not run it) |

CI runs the Rust tests with [cargo-nextest](https://nexte.st) on Linux and with `cargo test` on macOS. Windows CI builds the wheel and exercises it, but does not run the whole Rust suite.

## Rules CI or review will hold you to

- **Logic lives in `crates/core`.** `crates/cli` and `crates/mcp` only translate to and from it.
- **Scripts have fixed homes.** Code that is not Rust goes in `ui/`, `build/`, `test/` or an allowed host file. `crates/core/tests/layout.rs` holds the list and fails on anything else.
- **`ui/` uses no host globals.** It talks to a host through `ui/src/host/`.
- **A new RPC method** is registered in `crates/core/src/rpc.rs` and in `RPC_METHODS` in `hosts/vscode/server.js`.
- **Agent skills exist twice**, in `hosts/claude-code/skills/` and `hosts/codex/plugin/skills/` (`skills/` is a link to the second). Change both.
- **Behaviour and spec move together.** The specs in `docs/spec/` are in Vietnamese. Describe your change in English in the pull request and we will carry it into the spec.
- **Our own checks name tests.** `docs/insights/` has checks whose `automated` field names a test file or suite. If you rename or move that test, update the field, or the `insight` job fails.
- **No secrets and no private names.** This repository is public. Fixtures use made-up projects and `example.com`; strip machine paths and hostnames from captured reports.

## Tests

A bug fix comes with a test that fails without it. Rust unit tests sit beside the code, integration tests in `crates/*/tests/`, UI tests in `ui/test/`. A new rule in the gate or a new verdict writer needs a test for each case it refuses.

## Commits and pull requests

Use `type(scope): summary`, for example `fix(context): keep the goal`. Keep one concern per pull request, say what behaviour changes, and list what you ran. Add a screenshot for a visible UI change.

By contributing you agree that your work is released under the [MIT license](LICENSE).
