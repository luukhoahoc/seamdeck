# Seamdeck for Claude Code

This native Claude Code plugin (terminal; Claude Desktop's Code tab does not load it yet) connects two Seamdeck MCP servers, adds a `/seamdeck` command that opens the full app in your browser, and includes three skills:

- `/seamdeck`: starts `seamdeck web` for the session's repository (once per session) and opens the full app (Work, merge requests, Insight) in your default browser; if no opener works it prints the link. Claude Code's plugin API has no webview, so the app cannot be drawn inside it. It needs the built web UI in `~/.local/share/seamdeck/web` (or `SEAMDECK_WEB_UI`, or `ui/dist` in the repository). Changes follow the `claude-code` host's write switch in `work.json`.
- `seamdeck-ship`: an issue workflow from the source through verification to a recorded lesson, if there is one.
- `compound`: when and how to record a decision or lesson, and how to recheck a stale one.
- `decision-check`: review a diff against the verified decisions in force.

MCP servers (`.mcp.json`):

- `seamdeck`: `seamdeck mcp`, the agent tools below.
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
- `seamdeck_arch`: module boundaries and the verified decisions that cross them.
- `seamdeck_why`: source worth reading for a file or issue, and the decisions behind it.
- `seamdeck_path`: a route between two places in the code, with a reason for each step.
- `seamdeck_show`, `seamdeck_refresh`: one record, or the records that need another look.
- `seamdeck_record`: propose a decision or lesson; needs the host's write switch.

The MCP server defaults to the repository where it starts. To target a different checkout, pass its absolute path as the tool's `cwd` argument. Writes are limited to that repository's `docs/why/` and are validated before saving.

## Validate and test

```sh
claude plugin validate hosts/claude-code
claude plugin test hosts/claude-code
```
