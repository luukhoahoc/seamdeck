# Seamdeck for Claude Code

This native Claude Code plugin (terminal; Claude Desktop's Code tab does not load it yet) connects two Seamdeck MCP servers, adds a `/seamdeck` command that opens the full app in your browser, and includes two skills:

- `/seamdeck`: starts `seamdeck web` for the session's repository (once per session) and opens the full app (Work, merge requests, Insight) in your default browser; if no opener works it prints the link. Claude Code's plugin API has no webview, so the app cannot be drawn inside it. It needs the built web UI in `~/.local/share/seamdeck/web` (or `SEAMDECK_WEB_UI`, or `ui/dist` in the repository). Changes follow the `claude-code` host's write switch in `work.json`.
- `insight-files`: safe rules for reading and maintaining `docs/insights/<topic>/insight.json`.
- `seamdeck-ship`: an issue workflow from project context through verification and the Seamdeck gate.

MCP servers (`.mcp.json`):

- `seamdeck`: `seamdeck mcp`, the agent tools below, including the `record_*` writes.
- `workspace`: `seamdeck mcp --full --host claude-code --assume-ui` over the current project. It serves `seamdeck_open` and `seamdeck_rpc` for the Claude Desktop chat MCP App. It needs `app.html` beside the plugin, which only the packaged build has.

The source plugin does not bundle a Seamdeck executable. The release package `seamdeck-claude-code-<os>.zip` and `install.sh` include the executable. When you use the source plugin, install the Seamdeck CLI first using the [main install guide](../../README.md#install), and make sure `seamdeck` is available on `PATH` in the environment that launches Claude Code. The local package built by `build/package-harnesses.sh` includes a `seamdeck` executable and `app.html` beside the plugin and points `.mcp.json` to `${CLAUDE_PLUGIN_ROOT}/seamdeck` for a self-contained install.

## Install from this repository

From a Claude Code session, add this directory as a local marketplace and install the plugin:

```text
/plugin marketplace add ./hosts/claude-code
/plugin install seamdeck@claude-code
```

Alternatively, test it from the repository root without installing:

```sh
claude --plugin-dir ./hosts/claude-code
```

Then run `/seamdeck` to open the app in the browser.

The plugin's `.mcp.json` starts both servers over stdio. Restart or reload plugins if the MCP server was unavailable during startup. The Claude Desktop MCP App is a separate package under `hosts/claude-desktop`; this plugin does not provide that UI.

## Available MCP tools

- `seamdeck_map`: compact source and documentation map for the current repository.
- `seamdeck_context`: topic brief, active decisions, open items, and check status.
- `seamdeck_record_decision`: append a settled decision.
- `seamdeck_record_check`: record a verified self-verdict with evidence and commit.
- `seamdeck_record_open_item`: add or resolve a question, assumption, blocker, or risk.
- `seamdeck_record_flow`: move a topic through its project flow (level, plan, approval, review, release).
- `seamdeck_gate`: check topic validity, blockers, checks, and diff coverage before completion.

The MCP server defaults to the repository where it starts. To target a different checkout, pass its absolute path as the tool's `cwd` argument. Writes are limited to that repository's `docs/insights/` and are validated before saving.

## Validate and test

```sh
claude plugin validate hosts/claude-code
claude plugin test hosts/claude-code
```
