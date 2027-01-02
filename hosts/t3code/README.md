# T3 Code recipe

T3 Code `0.1.13-nightly.20261125.5258` (`bf961f8121c6336915ecf7b3f97ce6e68ab38fd7`) does not document a native MCP server configuration file: its `docs/user/tools.md` is absent at that revision. Do not edit T3 settings files by guessing their schema.

Build with `build/package-harnesses.sh /absolute/new-output-path` (the destination must not exist and must be outside the checkout). On the machine running the T3 server, add an MCP server using the supported Settings → Tools flow if present in your build, or configure the provider supported by T3. Set the executable to the packaged `t3code/seamdeck` path and arguments to:

```text
mcp --legacy-insight --project /absolute/path/to/git-root --app-html /absolute/path/to/t3code/insight.html
```

Both paths must be absolute; the HTML must be outside the repository being inspected. Use one server registration per project/scope and start a new thread after changing it. The HTML and executable must reside on the T3 server machine, not merely the UI client.

**Provider fallback:** the installed nightly's pinned `docs/user/html-renders.md` states that MCP Apps are supported for provider-configured Codex or Claude Code (Claude Code 2.1.301+); other providers show ordinary tool calls. Thus use Codex or qualifying Claude Code through T3 for inline Insight UI, or use any provider for plain MCP tools. This is provider fallback, not native T3 renderer support. The same docs say rendered pages are sandboxed; public resources may load, private/reserved network targets are blocked. Seamdeck's HTML is self-contained and does not require network access.

The build recipe packages the pair but does not touch T3 settings or assert host acceptance. Verify tool discovery and a real fixture read, then separately verify inline rendering on the installed build/provider.
