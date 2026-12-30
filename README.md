<p align="center">

<!-- mcp-name: io.github.luukhoahoc/seamdeck -->
  <img src="https://raw.githubusercontent.com/LuuKhoaHoc/seamdeck/main/docs/brand/icon.svg" alt="Seamdeck logo" width="128">
</p>

<h1 align="center">seamdeck</h1>

<p align="center">
  <b>Your agent says it's done. Ask the branch.</b><br>
  Seamdeck ties each check to the commit it covered, so yesterday's green test can't vouch for today's code.<br>
  <sub>A Rust CLI and MCP server, with a view in VS Code, OpenChamber, your agent app or a browser.</sub>
</p>

<p align="center">
  <a href="https://github.com/LuuKhoaHoc/seamdeck/actions/workflows/ci.yml"><img src="https://github.com/LuuKhoaHoc/seamdeck/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/LuuKhoaHoc/seamdeck/releases/latest"><img src="https://img.shields.io/github/v/release/LuuKhoaHoc/seamdeck" alt="GitHub release"></a>
  <a href="https://pypi.org/project/seamdeck/"><img src="https://img.shields.io/pypi/v/seamdeck" alt="PyPI"></a>
  <a href="https://www.npmjs.com/package/seamdeck"><img src="https://img.shields.io/npm/v/seamdeck" alt="npm"></a>
  <a href="https://github.com/LuuKhoaHoc/seamdeck/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LuuKhoaHoc/seamdeck/main/docs/images/topic-dark.webp">
  <img src="https://raw.githubusercontent.com/LuuKhoaHoc/seamdeck/main/docs/images/topic-light.webp" alt="A Seamdeck topic with sample data: two checks pass, one fails, one is not verified, and a check that CI passed is marked as needing a recheck">
</picture>
</p>

CI passed the lockout test. Then someone changed the lockout from 15 minutes to 60. The chat still says the test passed, and the branch knows better:

```text
$ seamdeck gate --topic RL --base main
✗ [check.stale] CHK-RL-01 needs a new look: 1 covered file(s) changed since 51e8c85
    fix: check it again at HEAD and record the verdict with its commit
not ok: 1 violation(s), 0 warning(s)
```

- **Start with the issue.** See tickets, pull requests and pipelines together in Work. Connect GitLab, GitHub or Linear. Tracker writes are off by default.
- **Keep the evidence with the code.** Insight stores the decision, the check and the commit it covered in `docs/insights/<topic>/insight.json`. A different agent can pick up the same record tomorrow.
- **Gate the merge.** `seamdeck gate` flags open blockers, stale or failing checks and changed files no check covers. It reports what's missing without changing your files.

[Overview](https://github.com/LuuKhoaHoc/seamdeck/blob/main/docs/overview.md) · [See it work](#see-it-work) · [Install](#install) · [VS Code](#vs-code) · [Zed](#zed) · [OpenChamber](#openchamber) · [Connect your agent](#connect-your-agent) · [Other hosts](#other-hosts) · [Develop](#develop)

## See it work

From a [Seamdeck checkout](https://github.com/LuuKhoaHoc/seamdeck), try the bundled example. No account, server or tracker connection needed.

```sh
seamdeck validate fixtures/insight-demo
```

```text
error: fixtures/insight-demo/docs/insights/broken-draft/insight.json#: [json] invalid JSON at line 7, column 0: EOF while parsing a list at line 7 column 0
topics: 3, checks: 20 (3 retired), invalid files: 1, errors: 1, warnings: 0
```

The [broken draft](https://github.com/LuuKhoaHoc/seamdeck/tree/main/fixtures/insight-demo/docs/insights/broken-draft) is deliberate. The command exits `1`, names the bad file and still counts the checks in the three valid topics. [Login rate limit](https://github.com/LuuKhoaHoc/seamdeck/blob/main/fixtures/insight-demo/docs/insights/login-rate-limit/insight.json) is one of them.

In your own Git repository, start with a preview:

```sh
seamdeck init --dry-run
seamdeck init
```

`init` writes the code map to `docs/insights/base.json` and `docs/insights/MAP.md`. Once you have a topic, run `seamdeck gate --topic <topic-id> --base origin/main` before opening a pull request. Use your actual base branch.

| Command | Question it answers |
|---|---|
| `seamdeck validate` | Can the next agent read the topic files? |
| `seamdeck gate --mode lite` | Are there known failures or open blockers? |
| `seamdeck gate` | Does passing evidence cover the changed files too? |
| `seamdeck flow --topic T` | Which step is this work at, and whose turn is it? |
| `seamdeck export --format mr` | What checks can I paste into the review? |
| `seamdeck export --format csv` | What can I hand to QA? |
| `seamdeck ladder <rev>` | Which branches and release tags contain a commit. UAT stays unknown |
| `seamdeck verify --topic T --check CHK-T-01 --source ci --run-id run-1 --covers 'src/**' --evidence URL "<cmd>"` | Run a guard, keep a receipt with check/source/run/evidence |
| `seamdeck verify --topic T --junit report.xml --commit SHA --evidence URL` | Record a JUnit (or `--ctrf`) report on the checks whose `automated` names its tests. Runs nothing |
| `seamdeck evidence --topic T --file receipts.jsonl` | Import offline receipts (JSONL) without running commands; duplicates are skipped |
| `seamdeck guards --topic T` | Which guard receipts are stale |
| `seamdeck accounts [--env uat]` | List the shared test-account pool (never prints secrets) |

The gate reads recorded evidence. It does **not** run your test suite, but in `full` mode a `pass` that covers the change needs a passing receipt at its commit (`evidence.unproven`), and any failing receipt there contradicts it. `seamdeck verify` exits 1 when the guard fails. It runs the command with `sh`, so where there is none (plain Windows) import a receipt with `seamdeck evidence` instead. A receipt proves that a run was recorded, not that it was meaningful: run it in CI when that matters. Exit codes: `0` passed, `1` violations, `2` usage or Git error.

### Test reports from CI

Give a check the test that proves it, then let CI record the result instead of the agent:

```bash
# insight.json: {"id": "CHK-T-01", "automated": "tests/test_login.py", ...}
seamdeck verify --topic T --junit junit.xml --commit "$CI_COMMIT_SHA" --evidence "$CI_JOB_URL"
```

`automated` must name, in full, one of: a test file (read from `--root`, the repository root by default), a suite or class of the report, a pytest module (`tests/test_login.py` for `tests.test_login`), or a Cargo integration test (`crates/x/tests/login.rs`, which nextest reports as `x::login`; `cargo test` itself writes no JUnit). Any failing test there is a `fail`, at least one passing test is a `pass`, and a check whose tests were all skipped or are not in the report keeps its verdict and is listed. A `fail` that a person recorded stays until a person changes it, a report `pass` never replaces a `fail` at the same commit, and nothing replaces a verdict from a newer commit. Exit codes: `0` all recorded results passed, `1` a check failed, `2` nothing could be recorded.

A report is not signed, so it proves as much as whoever wrote it: run this in the job that ran the tests. `seamdeck gate` and the Insight page say who proves each pass: `ci` (a report), `run` (a command seamdeck ran), `person`, `claimed` (only the author's word) or `contradicted` (a recorded run failed).

## Install

**Windows x64 (preview):** for [OpenChamber](#openchamber), add [seamdeck-openchamber-win32-x64.zip](https://github.com/luukhoahoc/seamdeck/releases/latest/download/seamdeck-openchamber-win32-x64.zip) directly. For VS Code, install [seamdeck-win32-x64.vsix](https://github.com/luukhoahoc/seamdeck/releases/latest/download/seamdeck-win32-x64.vsix) with **Extensions: Install from VSIX...**. Open a trusted local folder and run **Seamdeck: Diagnostics**. The extension starts its own bundled executable. No WSL, Node install or separate daemon required.

For the CLI or an MCP client, use [seamdeck.exe](https://github.com/luukhoahoc/seamdeck/releases/latest/download/seamdeck.exe). Run `.\seamdeck.exe --version` in PowerShell. For a local stdio MCP server, point the client at the absolute path to `seamdeck.exe` with arguments `mcp`, `--project`, and the absolute repository path. The Unix socket daemon, `install.sh` and `mcp --app-html` are not part of this preview.

**Linux x86_64 (glibc) and macOS on Apple Silicon:** choose one route.

**CLI only, including VS Code, Zed and OpenChamber users:**

```sh
pipx install seamdeck
# or: npm install -g seamdeck
seamdeck --version
```

You can also download the archive for your platform from [GitHub Releases](https://github.com/LuuKhoaHoc/seamdeck/releases/latest), verify it against `SHA256SUMS` and put the binary on `PATH`. From source, use `cargo install --path crates/cli --locked`.

**CLI plus desktop integrations:**

```sh
curl -fsSL https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/install.sh | sh
```

The installer checks downloads against `SHA256SUMS`. In a terminal it asks which detected apps to configure. **Without a terminal it configures every detected app.** Use `sh -s -- --dry-run` after the pipe to preview, or `sh -s -- --host codex,hermes` to limit the selection. Run it again to update. Follow any `ONE CLICK` instructions it prints. VS Code and Zed are separate installs. OpenChamber is handled by the installer (`--host openchamber`), but you add the extension in the app yourself.

Prefer to ask your agent? Paste this:

> Read https://github.com/LuuKhoaHoc/seamdeck/blob/main/docs/INSTALL_AGENT.md. Show me the install plan first. Install Seamdeck for the apps I choose, verify the result and tell me which steps still need me.

## VS Code

1. Install the CLI. Download [seamdeck.vsix](https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/seamdeck.vsix) and [SHA256SUMS](https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/SHA256SUMS) from the same release. Compare `shasum -a 256 seamdeck.vsix` with the entry for `seamdeck.vsix`.
2. Run the following from the download directory. Leave `serve` running unless your desktop integration already runs it.

   ```sh
   code --install-extension ./seamdeck.vsix
   seamdeck serve
   ```

3. Open a trusted local folder. Select Seamdeck in the Activity Bar or run **Seamdeck: Open in Editor**. Use **Seamdeck: Switch Project** for multi-root workspaces and **Seamdeck: Diagnostics** to check the connection.

The steps above are for Linux and macOS. The generic VSIX uses a local Unix socket. On Windows use the [dedicated Windows preview](#install). VS Code for the Web and remote workspaces are unsupported. Cursor, Antigravity IDE, Windsurf, VSCodium and Kiro are **compatibility targets**, not verified installs. [VS Code build and setup](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/vscode).

## Zed

Zed starts the CLI over stdio. It needs neither the VSIX nor `seamdeck serve`. Merge the [MCP example](https://github.com/LuuKhoaHoc/seamdeck/blob/main/hosts/zed/context_servers.json) into your workspace settings and replace the placeholder with the absolute Git root from `git rev-parse --show-toplevel`. Keep local paths out of version control.

Reload the workspace and ask the agent to call `seamdeck_map`. Check that the returned map names your repository. The [Zed guide](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/zed) covers the browser UI and a standalone smoke test. The integration supplies tools, not an embedded Zed panel.

## OpenChamber

Seamdeck runs as an extension in [OpenChamber](https://github.com/openchamber/openchamber) 2.10 or newer: a panel on the right rail, a full page and a tab on the phone.

**Windows x64 server (preview):** In **Settings → Extensions → Add extension**, select `seamdeck-openchamber-win32-x64.zip`, approve its local service and open a project. No separate CLI, daemon or socket binding. This installs the panel, not the agent's MCP configuration. Choose the package for the server OS, not the browser.

**Linux and macOS servers:**

1. On the machine that runs OpenChamber, run the installer. It installs the CLI, keeps `seamdeck serve` running as a user service, checks the extension against `SHA256SUMS` and unpacks it to `~/.local/share/seamdeck/openchamber`:

   ```sh
   curl -fsSL https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/install.sh | sh -s -- --host openchamber
   ```

   By hand instead: install the CLI, leave `seamdeck serve` running, and download [seamdeck-openchamber.zip](https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/seamdeck-openchamber.zip) and [SHA256SUMS](https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/SHA256SUMS) from the same release. Compare `shasum -a 256 seamdeck-openchamber.zip` with its entry.
2. In OpenChamber 2.10 or newer open **Settings → Extensions → Add extension**, pick that folder (or the zip) and approve the dialog. It lists one local service, which reaches the `seamdeck serve` socket, and nothing else.
3. Open a project. The Seamdeck icon appears on the rail; the extension's page gives you the full screen.

The project is the one open in OpenChamber. The panel can't change a tracker until you run `seamdeck host openchamber --write on`. **Add to chat** puts a brief in the OpenChamber composer. Copying goes through OpenChamber, because the sandboxed panel can't reach the clipboard itself.

Tested on OpenChamber 2.10.1 for Linux, installed from a folder, and at phone width in an emulated viewport. The installer was run against the release files in a scratch home on Linux and produced the same files as the zip, which passes `openchamber-guest-check`; installing from the zip inside the app, macOS and the iOS and Android apps haven't been tried. [OpenChamber build and setup](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/openchamber).

## Connect your agent

Register the MCP server once if your installer or plugin hasn't already done so:

```sh
claude mcp add seamdeck -- seamdeck mcp    # Claude Code
codex mcp add seamdeck -- seamdeck mcp     # Codex CLI and desktop
```

OpenCode, and OpenChamber with it, reads the server from `opencode.jsonc`:

```jsonc
{ "mcp": { "seamdeck": { "type": "local", "command": ["seamdeck", "mcp"], "enabled": true } } }
```

Ask the agent to call `seamdeck_map` before exploring and `seamdeck_context` when it starts a task. A branch like `feat/12-login` matches a topic whose tracker reference ends in `#12`.

- `seamdeck_record_decision` captures a choice and its rationale.
- `seamdeck_record_check` records what passed or failed, with evidence and a commit.
- `seamdeck_record_affect` updates one place a decision touches, once it is in sync or ruled out.
- `seamdeck_record_open_item` leaves a question for a person.
- `seamdeck_record_flow` moves a topic through its project flow.
- `seamdeck_gate` checks the branch before the agent reports completion.

### Project flow

Work that is more than a quick fix can follow one flow: spec, build, verify, review. The **Standard** level asks for your approval of the direction and of the result. **Full** adds a plan, and has the riskiest part built and approved before the rest. A typo needs neither, and topics without a flow work as before.

The topic page, the issue drawer and the merge request drawer show the current step, whose turn it is and one next action. Prompts are placed in your composer or copied. Seamdeck never runs an agent, and a host that can only send asks you first.

The session that built the work can't review it. The agent starts a fresh subagent, fixes what it finds, then starts another one. An approval stops counting when the brief or the meaning of a check changes, and a review when the covered code does. These records are a trace, not a lock: anyone who can edit the repository can edit them.

These tools can update repository files. Invalid updates leave the file unchanged. Tracker permissions are separate: enable writes per host in **Settings → Hosts** or with `seamdeck host <id> --write on`. Changes are audited. Keep tracker credentials out of Git. Launchers that need them can read an owner-only `~/.config/seamdeck/secrets.env` (mode `600`).

## Other hosts

| Host | Where to look | What to know |
|---|---|---|
| [Antigravity Desktop](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/antigravity) | Plugin sidebar | Separate from Antigravity IDE. Tested on Linux. |
| [Claude Desktop](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/claude-desktop) | MCP App in chat or the side panel | Confirm the `.mcpb` install. Chat tested on Linux; the Code tab is not supported. |
| [Claude Code](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/claude-code) | MCP tools, `insight-files`, `seamdeck-ship`, `/seamdeck` | `/seamdeck` starts `seamdeck web` and opens the app in your browser; Claude Code has no webview. Covered by the plugin tests, not tried in a live session. |
| Codex | Side panel tab and sidebar page (MCP App) | The installer adds the plugin. By hand, unpack `seamdeck-codex-<os>.zip`, then run `codex plugin marketplace add <dir>` and `codex plugin add seamdeck@seamdeck`. |
| Hermes Desktop | Sidebar or `/seamdeck` | The plugin uses the local service. Tested on Linux. |
| Browser | `seamdeck web --ui ui/dist` | Build the UI below first. The server binds to loopback and uses a one-run token. |
| T3 Code, DeepSeek Harness | Read-only Insight view | Local packages; not verified in live sessions. |

If the clipboard is unavailable, Seamdeck tries the system clipboard through the core, then shows selected text for manual copying. The [installation guide](https://github.com/LuuKhoaHoc/seamdeck/blob/main/docs/INSTALL_AGENT.md) covers managed profiles, restarts and removal.

## When Seamdeck is the wrong tool

Seamdeck doesn't run or schedule agents, replace your issue tracker or remember personal preferences. If all you need is a one-off test run, use your test runner. Seamdeck is useful when the next session or reviewer needs to see **which commit** that result covered.

## Develop

Use Rust stable, Node.js 22 and the pnpm version pinned in `ui/package.json`.

```sh
cargo test --workspace --locked
pnpm -C ui install --frozen-lockfile
pnpm -C ui typecheck && pnpm -C ui lint && pnpm -C ui test
pnpm -C ui build
npm --prefix hosts/vscode ci --ignore-scripts
npm --prefix hosts/vscode test
npm --prefix hosts/openchamber test
```

`cargo run -- schema` regenerates the JSON Schema and TypeScript types. `build/package-vscode.sh`, `build/package-harnesses.sh` and `build/package-openchamber.sh` take a new absolute path outside the checkout: a `.vsix` file, a directory and a directory, respectively. Build native packages on their target platform.

[Overview](https://github.com/LuuKhoaHoc/seamdeck/blob/main/docs/overview.md) · [Contributing](https://github.com/LuuKhoaHoc/seamdeck/blob/main/CONTRIBUTING.md) · [Host adapters](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts) · [Schema](https://github.com/LuuKhoaHoc/seamdeck/tree/main/schema) · [Specifications](https://github.com/LuuKhoaHoc/seamdeck/tree/main/docs/spec) · [Issues](https://github.com/LuuKhoaHoc/seamdeck/issues) · [Releases](https://github.com/LuuKhoaHoc/seamdeck/releases)

## License

[MIT](https://github.com/LuuKhoaHoc/seamdeck/blob/main/LICENSE)
