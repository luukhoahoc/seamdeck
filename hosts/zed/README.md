# Seamdeck for Zed

Zed connects to Seamdeck as a local MCP context server over stdio. Install Seamdeck and ensure `seamdeck` is on the `PATH` inherited by Zed. This configuration starts the server with an explicit absolute path to the target project; it does not rely on Zed's working directory.

## Configure one workspace

1. Get the repository's absolute Git root: `git rev-parse --show-toplevel`.
2. Open [`context_servers.json`](context_servers.json), replace `/absolute/path/to/your/repository` with that root, and copy its `context_servers` object into the target project's `.zed/settings.json`. Merge the object with existing settings; do not replace the file. Review `.zed/settings.json` before committing: it is a regular project file and may expose local paths or settings. If the file is already tracked, do not put private paths in it. For a new local-only configuration, add `.zed/settings.json` to that project's `.git/info/exclude` (not the shared `.gitignore`).
3. Open or reload that workspace in Zed. In **Settings → AI → MCP Servers**, check that `seamdeck` is active.

The example uses Zed's current custom-server `context_servers` syntax (`command`, `args`, `env`), not the old `mcpServers`/`source` format. Use `seamdeck_why` and `seamdeck_map` for read-only project navigation. `seamdeck_record` creates a candidate only when host writes are enabled; use Zed's approval prompts and inspect proposed writes.

## Open the Seamdeck UI

The UI bundle is built from the Seamdeck source checkout, not from the target project whose Insight page you want to open. From the Seamdeck source root:

```sh
pnpm -C ui install
pnpm -C ui build
seamdeck web --ui "$PWD/ui/dist" --project "/absolute/path/to/target/project"
```

`--ui` points to the bundle in the Seamdeck source checkout; `--project` selects the separate target project. The CLI serves the UI on loopback and opens a browser tab.

## Smoke check

With Python 3, Git, and the installed Seamdeck executable on `PATH`, run from any directory:

```sh
python3 /path/to/seamdeck-source/hosts/zed/smoke.py
```

The check parses the example, substitutes a temporary absolute Git root, and runs the installed CLI over stdio through `initialize`, `notifications/initialized`, `tools/list`, and read-only `seamdeck_why` and `seamdeck_map` calls. It confirms the returned map names the temporary project, regardless of the caller's working directory. It creates and removes only a disposable fixture; it does not edit Zed settings or require network services.
