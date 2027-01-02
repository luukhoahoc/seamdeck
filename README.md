<p align="center">

<!-- mcp-name: io.github.luukhoahoc/seamdeck -->
  <img src="https://raw.githubusercontent.com/LuuKhoaHoc/seamdeck/main/docs/brand/icon.svg" alt="Seamdeck logo" width="128">
</p>

<h1 align="center">seamdeck</h1>

<p align="center">
  <b>Find the code and the decisions behind it.</b><br>
  Seamdeck links source, architecture and verified project memory to the issues you ship.<br>
  <sub>A Rust CLI and MCP server, with a view in VS Code, OpenChamber, your agent app or a browser.</sub>
</p>

<p align="center">
  <a href="https://github.com/LuuKhoaHoc/seamdeck/actions/workflows/ci.yml"><img src="https://github.com/LuuKhoaHoc/seamdeck/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/LuuKhoaHoc/seamdeck/releases/latest"><img src="https://img.shields.io/github/v/release/LuuKhoaHoc/seamdeck" alt="GitHub release"></a>
  <a href="https://pypi.org/project/seamdeck/"><img src="https://img.shields.io/pypi/v/seamdeck" alt="PyPI"></a>
  <a href="https://www.npmjs.com/package/seamdeck"><img src="https://img.shields.io/npm/v/seamdeck" alt="npm"></a>
  <a href="https://github.com/LuuKhoaHoc/seamdeck/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

> [!IMPORTANT]
> **Upgrading from 0.10:** 0.11.0 removes the old Insight ledger: `gate`, `validate`, `verify`, `guards`, `evidence`, `export`, `flow` and `init`, and the MCP tools `seamdeck_context`, `seamdeck_gate` and `seamdeck_record_*`. Remove them from your scripts and agent rules first. Files in `docs/insights/` are left alone; `seamdeck migrate` lists them and the places that still call the old commands. To stay on the ledger, pin [0.10.1](https://github.com/LuuKhoaHoc/seamdeck/tree/v0.10.1#readme).

[Quick start](#quick-start) · [Install](#install) · [VS Code](#vs-code) · [Zed](#zed) · [OpenChamber](#openchamber) · [Connect your agent](#connect-your-agent) · [Develop](#develop)

## Quick start

[Install](#install) the CLI, then run it in the Git checkout you want to explore:

```sh
seamdeck arch
seamdeck why path/to/file.ts
seamdeck path path/to/entry.ts path/to/service.ts
seamdeck refresh
```

`arch` shows module boundaries, dependency layers and decisions linked to them. `why` and `path` give bounded source-backed reading hints, not a list of files to edit. If a relation isn't indexed, search the relevant source directly. Run them when needed from the CLI, MCP, or panel. The default ship prompt does not suggest graph queries.

After verified work, record zero or one reusable lesson with `seamdeck record <draft.json>`. `why` lists verified records first and candidate IDs separately. Changed, broken or replaced claims do not enter ordinary agent context. `seamdeck show <id>` inspects one record, and `seamdeck refresh` lists records that need review.

`seamdeck landed --from <source> <release> <commits>` says how much of each merged commit is really in the branch that ships. It compares content, so it recognizes a cherry-pick. It also notices a later revert, if the commit message says `This reverts`.

In the panel, **Today** lists what needs an action now, **Release** compares merged changes with the branch that ships, and **Insight** shows where the tracker and the code disagree. They read the tracker and Git when opened and store nothing.

Coming from 0.10? `seamdeck migrate` is a read-only inventory of the old files and the places that may still call the old commands. The panel never deletes them. Review the list in the exact checkout before deciding what to do.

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

The agent gets these tools:

| Tool | When to call it |
|---|---|
| `seamdeck_map` | Find modules, entry files and docs in a repo you don't know. |
| `seamdeck_arch` | See architecture and verified decisions for work spanning modules. |
| `seamdeck_why` / `seamdeck_path` | Find source worth reading, with a reason for each edge. |
| `seamdeck_show` / `seamdeck_refresh` | Inspect one record or find claims that need revalidation. |
| `seamdeck_record` | Propose a scoped candidate after verified work, if the host allows writes. |

Work boards, issues, pull requests and pipelines still use the connected tracker. Seamdeck does not run the agent or approve a change. The repository's workflow owns its approvals and tests. Enable host writes only where you intend to let the host make changes.

## Other hosts

| Host | Where to look | What to know |
|---|---|---|
| [Antigravity Desktop](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/antigravity) | Plugin sidebar | Separate from Antigravity IDE. Tested on Linux. |
| [Claude Desktop](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/claude-desktop) | MCP App in chat or the side panel | Confirm the `.mcpb` install. Chat tested on Linux; the Code tab is not supported. |
| [Claude Code](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts/claude-code) | MCP tools, `compound`, `seamdeck-ship`, `/seamdeck` | `/seamdeck` starts `seamdeck web` and opens the app in your browser; Claude Code has no webview. Covered by the plugin tests, not tried in a live session. |
| Codex | Side panel tab and sidebar page (MCP App) | The installer adds the plugin. By hand, unpack `seamdeck-codex-<os>.zip`, then run `codex plugin marketplace add <dir>` and `codex plugin add seamdeck@seamdeck`. |
| Hermes Desktop | Sidebar or `/seamdeck` | The plugin uses the local service. Tested on Linux. |
| Browser | `seamdeck web --ui ui/dist` | Build the UI below first. The server binds to loopback and uses a one-run token. |

If the clipboard is unavailable, Seamdeck tries the system clipboard through the core, then shows selected text for manual copying. The [installation guide](https://github.com/LuuKhoaHoc/seamdeck/blob/main/docs/INSTALL_AGENT.md) covers managed profiles, restarts and removal.

## When Seamdeck is the wrong tool

Seamdeck doesn't run or schedule agents, replace your issue tracker or remember personal preferences. It doesn't run or record your tests, and it doesn't decide whether a branch may ship. Seamdeck is useful when the next session or reviewer needs to know **why** the code is the way it is, or whether a merged change really reached the release.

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

`cargo run -- schema` regenerates the TypeScript declarations. `build/package-vscode.sh`, `build/package-harnesses.sh` and `build/package-openchamber.sh` take a new absolute path outside the checkout: a `.vsix` file, a directory and a directory, respectively. Build native packages on their target platform.

[Overview](https://github.com/LuuKhoaHoc/seamdeck/blob/main/docs/overview.md) · [Contributing](https://github.com/LuuKhoaHoc/seamdeck/blob/main/CONTRIBUTING.md) · [Host adapters](https://github.com/LuuKhoaHoc/seamdeck/tree/main/hosts) · [Schema](https://github.com/LuuKhoaHoc/seamdeck/tree/main/schema) · [Specifications](https://github.com/LuuKhoaHoc/seamdeck/tree/main/docs/spec) · [Issues](https://github.com/LuuKhoaHoc/seamdeck/issues) · [Releases](https://github.com/LuuKhoaHoc/seamdeck/releases)

## License

[MIT](https://github.com/LuuKhoaHoc/seamdeck/blob/main/LICENSE)
