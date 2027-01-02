#!/bin/sh
# Seamdeck installer: installs the binary, then puts Seamdeck inside the agent apps you pick.
#
#   curl -fsSL https://github.com/LuuKhoaHoc/seamdeck/releases/latest/download/install.sh | sh
#
# Run in a terminal it lists what it found and asks: the full set, or a choice.
# Without a terminal (an agent, CI) it installs into everything it finds.
#
# Options: --host all|<comma list of antigravity,claude-desktop,claude-code,codex,hermes,openchamber>
#          --yes        no questions: everything found (same as running without a terminal)
#          --version X.Y.Z   (default: latest release)     --prefix DIR   (default ~/.local)
#          --dry-run    show the plan, change nothing
# Environment: SEAMDECK_ASSETS=DIR uses the release files in DIR instead of downloading.
set -eu
# One group: with `curl | sh` the shell reads the script from stdin, so it must parse all of it
# before running anything, or a command that reads stdin (agy, claude) would swallow the rest.
{

REPO="LuuKhoaHoc/seamdeck"
HOSTS=""
YES=0
VERSION=latest
PREFIX="${HOME}/.local"
DRY=0

die() { printf 'seamdeck install: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --host) [ $# -ge 2 ] || die "--host needs a value"; HOSTS=$2; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    --version) [ $# -ge 2 ] || die "--version needs a value"; VERSION=${2#v}; shift 2 ;;
    --prefix) [ $# -ge 2 ] || die "--prefix needs a value"; PREFIX=$2; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) TRIPLE=x86_64-unknown-linux-gnu; OS=linux-x64; KERNEL=linux ;;
  Darwin-arm64) TRIPLE=aarch64-apple-darwin; OS=macos-arm64; KERNEL=darwin ;;
  *) die "no prebuilt binary for $(uname -s) $(uname -m). Supported: Linux x86_64 (glibc) and macOS Apple Silicon." ;;
esac

BIN_DIR="$PREFIX/bin"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/seamdeck"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
SD="$BIN_DIR/seamdeck"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/seamdeck-install.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

# --- what is on this machine ---------------------------------------------------------------
found_antigravity() { have agy; }
found_claude_code() { have claude; }
found_hermes() { have hermes || [ -d "$HERMES_HOME" ]; }
found_claude_desktop() {
  if [ "$KERNEL" = darwin ]; then [ -d /Applications/Claude.app ] || [ -d "$HOME/Applications/Claude.app" ]
  else have claude-desktop || [ -d /usr/lib/claude-desktop ] || [ -d "$CONFIG_DIR/Claude" ] || [ -d "$CONFIG_DIR/Claude-3p" ]; fi
}
codex_desktop() {
  if [ "$KERNEL" = darwin ]; then [ -d /Applications/Codex.app ] || [ -d "$HOME/Applications/Codex.app" ]
  else have codex-desktop; fi
}
found_codex() { have codex || codex_desktop; }
found_openchamber() {
  have openchamber && return 0
  if [ "$KERNEL" = darwin ]; then { [ -d /Applications/OpenChamber.app ] || [ -d "$HOME/Applications/OpenChamber.app" ]; } && return 0
  else [ -f /usr/share/applications/openchamber.desktop ] && return 0; fi
  [ -d "$CONFIG_DIR/openchamber" ]
}

label() {
  case "$1" in
    antigravity) echo "Antigravity desktop   Seamdeck in the sidebar" ;;
    claude-desktop) echo "Claude Desktop        Seamdeck in chat" ;;
    claude-code) echo "Claude Code           tools, skills and the /seamdeck pane" ;;
    codex) echo "Codex                 Seamdeck inside the desktop app, tools for the CLI" ;;
    hermes) echo "Hermes desktop        Seamdeck in the sidebar" ;;
    openchamber) echo "OpenChamber           Seamdeck panel, page and phone tab" ;;
  esac
}
ALL="antigravity claude-desktop claude-code codex hermes openchamber"
FOUND=""
for h in $ALL; do
  fn="found_$(echo "$h" | tr - _)"
  if "$fn"; then FOUND="$FOUND $h"; fi
done

# --- which hosts ---------------------------------------------------------------------------
INTERACTIVE=0
if [ -z "$HOSTS" ] && [ "$YES" = 0 ] && [ "$DRY" = 0 ] && ( : </dev/tty ) 2>/dev/null; then INTERACTIVE=1; fi

if [ "$INTERACTIVE" = 1 ]; then
  {
    say ""
    say "Seamdeck $VERSION for $OS"
    if [ -z "$FOUND" ]; then
      say "No supported agent app found (agy, Claude, claude, Codex, Hermes, OpenChamber). Only the seamdeck command will be installed."
    else
      say "Found on this machine:"
      n=0
      for h in $FOUND; do n=$((n + 1)); say "  $n) $(label "$h")"; done
      say ""
      printf 'Install into  [F] all of them (default)   [C] choose   [N] none, just the command : '
    fi
  } >/dev/tty
  if [ -n "$FOUND" ]; then
    read -r ans </dev/tty || ans=""
    case "$ans" in
      [Cc]*)
        printf 'Numbers to install, e.g. 1,3 : ' >/dev/tty
        read -r nums </dev/tty || nums=""
        HOSTS=""
        for num in $(printf '%s' "$nums" | tr ',' ' '); do
          n=0
          for h in $FOUND; do n=$((n + 1)); [ "$n" = "$num" ] && HOSTS="$HOSTS $h"; done
        done
        [ -n "$HOSTS" ] || HOSTS=none ;;
      [Nn]*) HOSTS=none ;;
      *) HOSTS="$FOUND" ;;
    esac
  fi
elif [ -z "$HOSTS" ]; then
  HOSTS="$FOUND"
fi
case "$HOSTS" in all) HOSTS="$ALL" ;; none) HOSTS="" ;; esac
HOSTS=$(printf '%s' "$HOSTS" | tr ',' ' ')
for h in $HOSTS; do
  case "$h" in antigravity|claude-desktop|claude-code|codex|hermes|openchamber) ;; *) die "unknown host: $h" ;; esac
done
wants() { case " $HOSTS " in *" $1 "*) return 0 ;; esac; return 1; }

# --- fetch helpers -------------------------------------------------------------------------
if [ "$VERSION" = latest ]; then
  BASE="https://github.com/$REPO/releases/latest/download"
else
  BASE="https://github.com/$REPO/releases/download/v$VERSION"
fi

fetch() { # fetch NAME -> $WORK/NAME
  if [ -n "${SEAMDECK_ASSETS:-}" ]; then
    [ -f "$SEAMDECK_ASSETS/$1" ] || die "$SEAMDECK_ASSETS/$1 is missing"
    cp "$SEAMDECK_ASSETS/$1" "$WORK/$1"
  else
    have curl || die "curl is required"
    curl -fsSL --retry 2 -o "$WORK/$1" "$BASE/$1" || die "could not download $BASE/$1"
  fi
}
verify() { # verify NAME against SHA256SUMS
  want=$(awk -v f="$1" '$2 == f {print $1}' "$WORK/SHA256SUMS")
  [ -n "$want" ] || die "$1 is not listed in SHA256SUMS"
  if have sha256sum; then got=$(sha256sum "$WORK/$1" | awk '{print $1}')
  else got=$(shasum -a 256 "$WORK/$1" | awk '{print $1}'); fi
  [ "$want" = "$got" ] || die "checksum mismatch for $1"
}
get() { fetch "$1"; verify "$1"; }
unpack_zip() { # unpack_zip NAME DEST  (one top folder is unwrapped; files at the zip root are used as they are)
  rm -rf "$2.new"; mkdir -p "$2.new"
  if have unzip; then unzip -q "$WORK/$1" -d "$2.new"
  elif have python3; then python3 -m zipfile -e "$WORK/$1" "$2.new"
  else die "unzip or python3 is required"; fi
  top=$(ls -A "$2.new" | head -n 1); src="$2.new"
  [ "$(ls -A "$2.new" | wc -l | tr -d ' ')" = 1 ] && [ -d "$2.new/$top" ] && src="$2.new/$top"
  chmod +x "$src/bin/seamdeck" "$src/seamdeck" 2>/dev/null || true
  rm -rf "$2"; mv "$src" "$2"; rm -rf "$2.new"
}

NEED_SERVICE=0
if wants hermes; then NEED_SERVICE=1; fi
if wants openchamber; then NEED_SERVICE=1; fi

if [ "$DRY" = 1 ]; then
  say "dry run: nothing is downloaded or changed."
  say "  platform : $OS ($TRIPLE)"
  say "  version  : $VERSION"
  say "  binary   : $SD"
  say "  hosts    : ${HOSTS:-none}   (found: ${FOUND:-none})"
  [ "$NEED_SERVICE" = 1 ] && say "  service  : seamdeck serve as a user service (Hermes and OpenChamber talk to it)"
  exit 0
fi

# --- the command ---------------------------------------------------------------------------
fetch SHA256SUMS
BIN_ARCHIVE="seamdeck-$TRIPLE.tar.gz"
get "$BIN_ARCHIVE"
mkdir -p "$BIN_DIR" "$DATA_DIR"
tar -xzf "$WORK/$BIN_ARCHIVE" -C "$WORK" seamdeck
cp "$WORK/seamdeck" "$BIN_DIR/seamdeck.new"; chmod 755 "$BIN_DIR/seamdeck.new"
mv "$BIN_DIR/seamdeck.new" "$SD"
say ""
say "installed   $("$SD" --version) -> $SD"

FAILED=0
ok() { say "ready       $1"; }
todo() { say "ONE CLICK   $1"; }
bad() { say "NOT wired   $1"; FAILED=1; }

# --- the shared service (Hermes and OpenChamber talk to it) ---------------------------------------------
SERVICE_NOTE=""
install_service() { # install_service ARGS...
  SERVE_ARGS="$*"
  if [ "$KERNEL" = linux ]; then
    have systemctl || { SERVICE_NOTE="no systemd: start it yourself with: $SD serve $SERVE_ARGS"; return 1; }
    unit="$CONFIG_DIR/systemd/user/seamdeck.service"
    if [ -f "$unit" ]; then
      systemctl --user restart seamdeck.service >/dev/null 2>&1 \
        || { SERVICE_NOTE="kept your existing $unit but could not restart it; run: systemctl --user restart seamdeck.service"; return 1; }
      SERVICE_NOTE="kept your existing $unit (restarted it to load the new binary)"
      return 0
    fi
    mkdir -p "$(dirname "$unit")"
    cat >"$unit" <<UNIT
[Unit]
Description=seamdeck serve: one core for every desktop host
After=graphical-session.target

[Service]
EnvironmentFile=-%h/.config/seamdeck/secrets.env
ExecStart=$SD serve $SERVE_ARGS
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload >/dev/null 2>&1 && systemctl --user enable --now seamdeck.service >/dev/null 2>&1 \
      || { SERVICE_NOTE="wrote $unit but could not start it; run: systemctl --user enable --now seamdeck.service"; return 1; }
    SERVICE_NOTE="started seamdeck.service (systemd user unit)"
  else
    plist="$HOME/Library/LaunchAgents/com.seamdeck.serve.plist"
    mkdir -p "$(dirname "$plist")"
    cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.seamdeck.serve</string>
  <key>ProgramArguments</key><array>
    <string>/bin/sh</string><string>-c</string>
    <string>f="\$HOME/.config/seamdeck/secrets.env"; if [ -f "\$f" ] &amp;&amp; [ -O "\$f" ] &amp;&amp; [ "\$(stat -f %Lp "\$f")" = 600 ]; then set -a; . "\$f"; set +a; fi; exec "$SD" serve $SERVE_ARGS</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
PLIST
    launchctl bootout "gui/$(id -u)/com.seamdeck.serve" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$plist" >/dev/null 2>&1 \
      || { SERVICE_NOTE="wrote $plist but could not start it; run: launchctl bootstrap gui/$(id -u) $plist"; return 1; }
    SERVICE_NOTE="started com.seamdeck.serve (launchd agent)"
  fi
}

# Seamdeck before 0.6 injected its panel into Codex desktop through a DevTools port: drop its bundle
# and the port flag this installer added, and restart the service that was injecting it.
remove_injected_panel() {
  rm -rf "$DATA_DIR/codex"
  flags="$CONFIG_DIR/codex-flags.conf"
  if grep -qs "^# seamdeck: DevTools port" "$flags"; then
    sed '/^# seamdeck: DevTools port/{N;d;}' "$flags" >"$WORK/codex-flags.conf"
    cat "$WORK/codex-flags.conf" >"$flags"
  fi
  if [ "$KERNEL" = linux ]; then systemctl --user try-restart seamdeck.service >/dev/null 2>&1 || true
  else launchctl kickstart -k "gui/$(id -u)/com.seamdeck.serve" >/dev/null 2>&1 || true; fi
}

# --- hosts ---------------------------------------------------------------------------------
if wants antigravity; then
  zip="seamdeck-antigravity-$OS.zip"; get "$zip"
  unpack_zip "$zip" "$DATA_DIR/antigravity"
  if have agy && agy plugin install "$DATA_DIR/antigravity" >"$WORK/agy.log" 2>&1; then
    ok "Antigravity: restart it, then open Seamdeck from the sidebar or ask the agent to open it"
  else bad "antigravity: $(tail -n 1 "$WORK/agy.log" 2>/dev/null || echo 'the agy command is not on PATH')"; fi
fi

if wants claude-desktop; then
  f="seamdeck-claude-desktop-$OS.mcpb"; get "$f"
  CD="$DATA_DIR/claude-desktop"
  mkdir -p "$CD"; cp "$WORK/$f" "$CD/seamdeck.mcpb"
  # A managed (3p) Claude Desktop has no Extensions page: its MCP servers live in the applied
  # profile under configLibrary. Detect that and write the server there; otherwise open the .mcpb.
  LIB="$CONFIG_DIR/Claude-3p/configLibrary"
  [ "$KERNEL" = darwin ] && LIB="$HOME/Library/Application Support/Claude-3p/configLibrary"
  PROFILE=""
  if [ -f "$LIB/_meta.json" ] && have python3; then
    PROFILE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]+"/_meta.json")).get("appliedId",""))' "$LIB" 2>/dev/null || true)
    [ -f "$LIB/$PROFILE.json" ] || PROFILE=""
  fi
  if [ -n "$PROFILE" ]; then
    if have unzip; then unzip -o -q "$CD/seamdeck.mcpb" 'server/*' -d "$CD"
    else python3 -m zipfile -e "$CD/seamdeck.mcpb" "$CD/unz" && rm -rf "$CD/server" && mv "$CD/unz/server" "$CD/server" && rm -rf "$CD/unz"; fi
    chmod 755 "$CD/server/seamdeck"
    mkdir -p "$DATA_DIR/backups"
    cp -p "$LIB/$PROFILE.json" "$DATA_DIR/backups/claude-3p-$PROFILE.json.$(date +%Y%m%d%H%M%S)"
    if python3 - "$LIB/$PROFILE.json" "$CD/server/seamdeck" "$CD/server/app.html" <<'PY'
import json, os, sys
path, binary, app_html = sys.argv[1:4]
script = ('f="$HOME/.config/seamdeck/secrets.env"; if [ -f "$f" ] && [ -O "$f" ] && '
          '[ "$(stat -c %a "$f" 2>/dev/null || stat -f %Lp "$f")" = 600 ]; then set -a; . "$f"; set +a; fi; '
          'exec "$1" mcp --app-html "$2" --full --host claude-desktop --assume-ui')
entry = {"name": "seamdeck", "transport": "stdio", "command": "/bin/sh",
         "args": ["-c", script, "seamdeck", binary, app_html]}
d = json.load(open(path))
servers = [s for s in d.get("managedMcpServers", []) if s.get("name") != "seamdeck"]
servers.append(entry)
d["managedMcpServers"] = servers
tmp = path + ".seamdeck.tmp"
with open(tmp, "w") as fh:
    json.dump(d, fh, indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY
    then ok "Claude Desktop (managed): Seamdeck added to $LIB/$PROFILE.json. Quit and reopen Claude Desktop, then ask Claude to open Seamdeck"
    else bad "claude-desktop: could not update $LIB/$PROFILE.json (backup is in $DATA_DIR/backups)"; fi
  else
    opener=xdg-open; [ "$KERNEL" = darwin ] && opener=open
    if have "$opener" && "$opener" "$CD/seamdeck.mcpb" >/dev/null 2>&1; then
      todo "Claude Desktop: confirm the Seamdeck install dialog"
    else
      todo "Claude Desktop: open $CD/seamdeck.mcpb (double-click, or Settings > Extensions > Advanced > Install)"
    fi
  fi
fi

if wants claude-code; then
  zip="seamdeck-claude-code-$OS.zip"; get "$zip"
  MP="$DATA_DIR/claude-code-marketplace"
  rm -rf "$MP"; mkdir -p "$MP/.claude-plugin"
  unpack_zip "$zip" "$MP/plugin"
  cat >"$MP/.claude-plugin/marketplace.json" <<'JSON'
{
  "name": "seamdeck",
  "owner": { "name": "Seamdeck" },
  "description": "Seamdeck for Claude Code.",
  "plugins": [
    { "name": "seamdeck", "source": "./plugin", "description": "Work boards, a code map and recorded decisions for the repository, and a Seamdeck pane." }
  ]
}
JSON
  if have claude; then
    claude plugin marketplace add "$MP" >"$WORK/cc.log" 2>&1 || claude plugin marketplace update seamdeck >>"$WORK/cc.log" 2>&1 || true
    if claude plugin install seamdeck@seamdeck >>"$WORK/cc.log" 2>&1 || claude plugin update seamdeck@seamdeck >>"$WORK/cc.log" 2>&1; then
      ok "Claude Code: start a new session and run /seamdeck"
    else bad "claude-code: $(tail -n 1 "$WORK/cc.log")"; fi
  else bad "claude-code: the claude command is not on PATH"; fi
fi

if wants codex; then
  if have codex; then
    codex mcp remove seamdeck >/dev/null 2>&1 || true
    if codex mcp add seamdeck -- "$SD" mcp >"$WORK/cx.log" 2>&1; then ok "Codex CLI: restart Codex; the seamdeck_* tools are available to the agent"
    else bad "codex cli: $(tail -n 1 "$WORK/cx.log")"; fi
  fi
  if codex_desktop; then
    get "seamdeck-codex-$OS.zip"
    MP="$DATA_DIR/codex-plugin"
    unpack_zip "seamdeck-codex-$OS.zip" "$MP"
    chmod +x "$MP/seamdeck/bin/seamdeck"
    if have codex; then
      codex plugin marketplace remove seamdeck >/dev/null 2>&1 || true
      if codex plugin marketplace add "$MP" >"$WORK/cxp.log" 2>&1 && codex plugin add seamdeck@seamdeck >>"$WORK/cxp.log" 2>&1; then
        remove_injected_panel
        ok "Codex desktop: restart it, then open Seamdeck from the side panel, or under More in the sidebar"
      else bad "codex desktop: $(tail -n 1 "$WORK/cxp.log")"; fi
    else todo "Codex desktop: install the codex command, then run: codex plugin marketplace add $MP && codex plugin add seamdeck@seamdeck"; fi
  fi
fi

if wants hermes; then
  get seamdeck-hermes-plugin.zip
  dest="$HERMES_HOME/plugins/seamdeck"
  unpack_zip seamdeck-hermes-plugin.zip "$WORK/hermes-plugin"
  mkdir -p "$HERMES_HOME/plugins"; rm -rf "$dest"; cp -R "$WORK/hermes-plugin" "$dest"
  if have hermes && hermes plugins enable seamdeck </dev/null >"$WORK/hm.log" 2>&1; then enabled=1; else enabled=0; fi
  if [ "$NEED_SERVICE" = 1 ]; then install_service || true; NEED_SERVICE=0; fi
  if [ "$enabled" = 1 ]; then ok "Hermes desktop: restart it, Seamdeck is in the sidebar"
  else todo "Hermes desktop: run \`hermes plugins enable seamdeck\`, then restart it"; fi
elif [ "$NEED_SERVICE" = 1 ]; then
  install_service || true
fi

if wants openchamber; then
  get seamdeck-openchamber.zip
  unpack_zip seamdeck-openchamber.zip "$DATA_DIR/openchamber"
  if [ -f "$DATA_DIR/openchamber/package.json" ]; then
    todo "OpenChamber: Settings > Extensions > Add extension, pick the folder $DATA_DIR/openchamber and approve it. Skip if Seamdeck is already listed: this run updated its files in place"
  else bad "openchamber: the extension package is incomplete"; fi
fi

[ -z "$SERVICE_NOTE" ] || say "service     $SERVICE_NOTE"
[ -n "$HOSTS" ] || say "no agent app selected: only the seamdeck command was installed. Re-run with --host to add one."
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) say "note        add $BIN_DIR to your PATH to run seamdeck from a shell" ;; esac
[ "$FAILED" = 0 ]
}
exit $?
