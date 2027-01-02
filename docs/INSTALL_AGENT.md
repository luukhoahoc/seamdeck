# Install Seamdeck (guide for a coding agent)

This guide installs the **published release**. Do not install, update, or overwrite an existing plugin or binary without the user's explicit confirmation. Updating from 0.10 removes the old Insight commands and MCP tools; show the user the upgrade note in the [README](../README.md) first. To try an unreleased checkout, build it and run the tests against isolated settings; see [Develop](../README.md#develop).

**Native Windows x64:** follow the [Windows preview](../README.md#install) instead of running the shell installer. Use only a matching Windows CI artifact or a release explicitly containing the Windows build. For OpenChamber on Windows use Add extension with `seamdeck-openchamber-win32-x64.zip`, approve the service and verify Insight in an open project. Do not install a separate CLI for the panel or substitute the generic ZIP or VSIX. Stop if that artifact is missing.

For **VS Code or Zed only**, skip the multi-app installer. Install the CLI with `pipx install seamdeck` or `npm install -g seamdeck`, then follow the [VS Code guide](../hosts/vscode/README.md) or [Zed guide](../hosts/zed/README.md). For VS Code, verify `seamdeck.vsix` against the same release's `SHA256SUMS`, use a trusted local folder and check **Seamdeck: Diagnostics**. For Zed, merge only the requested MCP entry and keep machine-specific paths out of Git. Never grant workspace trust on the user's behalf.

1. Run the installer. It needs `curl`, `tar` and `unzip` (or `python3`), and checks every download against `SHA256SUMS`.

   ```sh
   curl -fsSL https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/install.sh | sh
   ```

   Without a terminal it installs into every app it finds: Antigravity (`agy`), Claude Desktop, Claude Code (`claude`), Codex (`codex` and the desktop app), Hermes, OpenChamber (the `openchamber` command, its app or a `~/.config/openchamber` folder). Use `--dry-run` first to see the plan, `--host antigravity,codex` to limit it (ids: `antigravity`, `claude-desktop`, `claude-code`, `codex`, `hermes`, `openchamber`; or `all`). If the user wants to choose, tell them to run the command themselves in a terminal: it then asks "all of them or choose".
2. Read the output. Lines start with `installed` (the command), `ready` (done), `ONE CLICK` (done except one step only the user can do), `NOT wired` (failed, with the reason). A non-zero exit means at least one `NOT wired`.
3. Check `~/.local/bin/seamdeck --version`. If `~/.local/bin` is not on `PATH`, tell the user; do not edit their shell profile.
4. Report each `ONE CLICK` line to the user as their remaining step:
   - **Antigravity:** restart it. Seamdeck is on already and works on whichever repository the agent is in; nothing to enter.
   - **Claude Desktop:** with a normal install, confirm the install dialog (opened for them); if none appeared, open `~/.local/share/seamdeck/claude-desktop/seamdeck.mcpb`. On a managed (3p) profile there is no Extensions page, so the installer writes a `seamdeck` entry into the applied profile in `~/.config/Claude-3p/configLibrary` (backup in `~/.local/share/seamdeck/backups`); it needs `python3`. Then quit and reopen Claude Desktop. The Code tab does not show Seamdeck yet.
   - **Claude Code:** new session, run `/seamdeck`.
   - **Codex:** restart Codex, then open **Seamdeck** from the side panel of a chat, or under **More** in the sidebar.
   - **Hermes:** if `hermes plugins enable seamdeck` was not run for them, run it, then restart Hermes.
   - **OpenChamber (2.10 or newer):** the installer unpacks the extension to `~/.local/share/seamdeck/openchamber` and keeps `seamdeck serve` running as a user service, but only the user can add the extension: **Settings → Extensions → Add extension**, pick that folder, approve the dialog (it lists one local service that reaches the `seamdeck serve` socket, and nothing else). If Seamdeck is already listed there, nothing to do: a re-run updates the files in place. The panel is read-only until the user runs `seamdeck host openchamber --write on`; tell them, don't run it. Tested on Linux with OpenChamber 2.10.1 only.

Supported: Linux x86_64 (glibc) and macOS on Apple Silicon. On anything else, stop and say so.

Do not: edit the user's agent configuration by hand, turn on write access for a host (it is off until the user enables it in Seamdeck Settings), or print tokens from `~/.config/seamdeck/secrets.env`. An existing `seamdeck.service` unit is kept, not overwritten.

Update: run the same command again. Uninstall: remove `~/.local/bin/seamdeck` and `~/.local/share/seamdeck`; `agy plugin uninstall seamdeck`, `claude plugin uninstall seamdeck@seamdeck`, `codex plugin marketplace remove seamdeck`, `codex mcp remove seamdeck`, `hermes plugins remove seamdeck`; `systemctl --user disable --now seamdeck.service` (or `launchctl bootout gui/$(id -u)/com.seamdeck.serve`); remove the Seamdeck extension in Claude Desktop settings and in OpenChamber (Settings → Extensions).
