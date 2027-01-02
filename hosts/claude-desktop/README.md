# Claude Desktop MCPB package

Build with `build/package-harnesses.sh /absolute/new-output-path` (the destination must not exist and must be outside the checkout). The recipe creates `seamdeck.mcpb` for Linux, containing the CLI and the single-file Seamdeck app (Work, merge requests, Insight).

Install the `.mcpb` through Claude Desktop's Extensions UI; there is nothing to enter. The agent passes `cwd` (the repository it works in) to `seamdeck_open`, and the page opens on that repository, or on its project picker when nothing named one yet. The command loads `~/.config/seamdeck/secrets.env` only when it is yours and mode 600, then runs `seamdeck mcp --project <absolute-git-root> --app-html <absolute-html-outside-root> --full --host claude-desktop --assume-ui`. Writes stay off until you turn them on for `claude-desktop` in Settings › Hosts.

`--assume-ui` is needed: Claude Desktop's `initialize` carries empty capabilities (no `io.modelcontextprotocol/ui`) yet it renders MCP Apps, so a server that waits for the extension serves plain text and the frame stays empty or reports "Unable to reach". Claude also caches `tools/list` per connector session: after changing the server, restart Claude Desktop instead of opening a new chat.

The page asks an inline frame for a working height and shows a fullscreen button when the host lists `fullscreen` in `availableDisplayModes`.

Build-time validation/packing uses `@anthropic-ai/mcpb@2.1.2`; the generated MCPB is local output, not tracked. The manifest declares MCPB 0.3 and Linux only. Validate tools and MCP Apps rendering separately: package validity does not prove rendering on every Claude Desktop build/provider. Claude Desktop Linux platform support is limited to the officially documented Ubuntu/Debian requirements; other distributions are not asserted supported.
