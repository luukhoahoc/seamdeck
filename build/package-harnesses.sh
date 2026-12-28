#!/usr/bin/env bash
# Build local host bundles without modifying an existing output directory.
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(git -C "$SCRIPT_DIR/.." rev-parse --show-toplevel)"
if [[ $# -ne 1 || -z "$1" ]]; then
  echo "usage: $0 /absolute/new-output-dir-outside-repository" >&2
  exit 2
fi
OUT_INPUT=$1
[[ "$OUT_INPUT" = /* ]] || { echo 'output path must be absolute' >&2; exit 2; }
[[ ! -e "$OUT_INPUT" && ! -L "$OUT_INPUT" ]] || { echo "output must not already exist: $OUT_INPUT" >&2; exit 2; }
OUT_PARENT=$(cd -- "$(dirname -- "$OUT_INPUT")" && pwd -P)
OUT="$OUT_PARENT/$(basename -- "$OUT_INPUT")"
case "$OUT/" in "$ROOT/"*) echo "output must be outside repository: $OUT" >&2; exit 2;; esac
command -v cargo >/dev/null || { echo 'cargo is required' >&2; exit 2; }
command -v node >/dev/null || { echo 'node is required' >&2; exit 2; }
command -v npm >/dev/null || { echo 'npm is required' >&2; exit 2; }
# Keep Cargo's configured home/rustup toolchain intact; isolate only npm/mcpb.
# SEAMDECK_BIN: package an existing binary (for example the macOS one from CI) instead of building here.
if [[ -n "${SEAMDECK_BIN:-}" ]]; then
  [[ "$SEAMDECK_BIN" = /* && -x "$SEAMDECK_BIN" ]] || { echo 'SEAMDECK_BIN must be an absolute path to an executable' >&2; exit 2; }
else
  cargo build --release --locked --bin seamdeck --manifest-path "$ROOT/Cargo.toml"
fi
(cd "$ROOT/ui" && node scripts/build.mjs && node scripts/build-mcp-app.mjs)
BIN="${SEAMDECK_BIN:-$ROOT/target/release/seamdeck}"; HTML="$ROOT/ui/dist/mcp-app/insight.html"; APP_HTML="$ROOT/ui/dist/mcp-app/seamdeck.html"; MERMAID_JS="$ROOT/ui/dist/mcp-app/mermaid.js"
[[ -x "$BIN" && -s "$HTML" && -s "$APP_HTML" && -s "$MERMAID_JS" && -s "$ROOT/ui/dist/hermes/seamdeck/desktop/plugin.js" ]] || { echo 'CLI or MCP App HTML missing; build failed' >&2; exit 1; }
mkdir -m 0700 "$OUT"
mkdir -p "$OUT/antigravity/bin" "$OUT/antigravity/assets" "$OUT/t3code" "$OUT/claude-desktop/server" "$OUT/claude-code"
install -m 0755 "$BIN" "$OUT/antigravity/bin/seamdeck"
install -m 0644 "$APP_HTML" "$OUT/antigravity/assets/app.html"
install -m 0644 "$MERMAID_JS" "$OUT/antigravity/assets/mermaid.js"
install -m 0644 "$ROOT/hosts/codex/plugin/assets/logo.svg" "$OUT/antigravity/assets/logo.svg"
install -m 0755 "$BIN" "$OUT/t3code/seamdeck"
install -m 0644 "$HTML" "$OUT/t3code/insight.html"
install -m 0755 "$BIN" "$OUT/claude-desktop/server/seamdeck"
install -m 0644 "$APP_HTML" "$OUT/claude-desktop/server/app.html"
install -m 0644 "$MERMAID_JS" "$OUT/claude-desktop/server/mermaid.js"
mkdir -p "$OUT/hermes"
cp -R "$ROOT/ui/dist/hermes/seamdeck" "$OUT/hermes/seamdeck"
install -m 0755 "$BIN" "$OUT/claude-code/seamdeck"
install -m 0644 "$APP_HTML" "$OUT/claude-code/app.html"
install -m 0644 "$MERMAID_JS" "$OUT/claude-code/mermaid.js"
cp -R "$ROOT/hosts/claude-code/.claude-plugin" "$ROOT/hosts/claude-code/.mcp.json" "$ROOT/hosts/claude-code/README.md" "$ROOT/hosts/claude-code/hooks" "$ROOT/hosts/claude-code/skills" "$OUT/claude-code/"
node - "$OUT/claude-code/.mcp.json" <<'NODE'
const fs = require('node:fs');
const configPath = process.argv[2];
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const binary = '${CLAUDE_PLUGIN_ROOT}/seamdeck';
config.mcpServers.seamdeck.command = binary;
config.mcpServers.workspace.args[3] = binary;
fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + String.fromCharCode(10));
NODE
rm -rf "$OUT/claude-code/.claude-plugin/types"
cp "$ROOT/hosts/antigravity/plugin.json" "$ROOT/hosts/antigravity/mcp_config.json" "$OUT/antigravity/"
cp -R "$ROOT/hosts/antigravity/rules" "$ROOT/hosts/claude-code/skills" "$OUT/antigravity/"  # one skill source for both hosts
cp "$ROOT/hosts/antigravity/README.md" "$OUT/antigravity/"
cp "$ROOT/hosts/claude-desktop/manifest.json" "$ROOT/hosts/claude-desktop/README.md" "$OUT/claude-desktop/"
# Codex plugin: a local marketplace with the seamdeck plugin, its skills, the tools server and the app
# server. Codex starts the app server with the plugin root as its working directory, so `$(pwd -P)` finds
# the packaged pair.
mkdir -p "$OUT/codex-plugin/.agents/plugins" "$OUT/codex-plugin/seamdeck/bin" "$OUT/codex-plugin/seamdeck/assets"
cp -R "$ROOT/hosts/codex/plugin/." "$OUT/codex-plugin/seamdeck/"
install -m 0755 "$BIN" "$OUT/codex-plugin/seamdeck/bin/seamdeck"
install -m 0644 "$APP_HTML" "$OUT/codex-plugin/seamdeck/assets/app.html"
install -m 0644 "$MERMAID_JS" "$OUT/codex-plugin/seamdeck/assets/mermaid.js"
sed 's#"./hosts/codex/plugin"#"./seamdeck"#' "$ROOT/.agents/plugins/marketplace.json" >"$OUT/codex-plugin/.agents/plugins/marketplace.json"
node - "$OUT/codex-plugin/seamdeck/.mcp.json" <<'NODE'
const fs = require('node:fs');
const configPath = process.argv[2];
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const launcher = [
  'f="$HOME/.config/seamdeck/secrets.env"; if [ -f "$f" ] && [ -O "$f" ] && [ "$(stat -c %a "$f" 2>/dev/null || stat -f %Lp "$f")" = 600 ]; then set -a; . "$f"; set +a; fi;',
  'exec "$(pwd -P)/bin/seamdeck" mcp --app-html "$(pwd -P)/assets/app.html" --full --host codex --assume-ui',
].join(' ');
// Codex starts a server with a short list of variables; the app server also needs CODEX_HOME.
config.mcpServers.workspace = { command: 'sh', args: ['-c', launcher, 'seamdeck'], cwd: '.', env_vars: ['CODEX_HOME'] };
fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
NODE
# Isolate npm's cache and rc files; keep HOME so version managers (mise shims) still find their config.
TOOL_HOME=$(mktemp -d "${TMPDIR:-/tmp}/seamdeck-packaging.XXXXXX")
trap 'rm -rf -- "$TOOL_HOME"' EXIT
: >"$TOOL_HOME/user.npmrc"; : >"$TOOL_HOME/global.npmrc"
export npm_config_cache="$TOOL_HOME/npm-cache" npm_config_userconfig="$TOOL_HOME/user.npmrc" npm_config_globalconfig="$TOOL_HOME/global.npmrc" npm_config_update_notifier=false
npx --yes @anthropic-ai/mcpb@2.1.2 validate "$OUT/claude-desktop/manifest.json"
npx --yes @anthropic-ai/mcpb@2.1.2 pack "$OUT/claude-desktop" "$OUT/seamdeck.mcpb"
if command -v agy >/dev/null; then agy plugin validate --strict "$OUT/antigravity"; else echo 'agy unavailable: skipped strict Antigravity validation' >&2; fi
printf 'Bundles: %s\n' "$OUT"
printf 'T3 Code recipe uses CLI+HTML at %s; app integration via provider-configured Codex/Claude Code (not T3-native app rendering).\n' "$OUT/t3code"
