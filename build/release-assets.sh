#!/usr/bin/env bash
# Assemble every GitHub Release file from three prebuilt binaries (the ones inside the CI wheels).
#   build/release-assets.sh /abs/linux/seamdeck /abs/macos/seamdeck /abs/windows/seamdeck.exe /abs/new/out-dir
# Needs ui dependencies, npm ci --ignore-scripts in hosts/vscode, node, npm, zip and tar.
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(git -C "$SCRIPT_DIR/.." rev-parse --show-toplevel)"
[[ $# -eq 4 && "$1" = /* && "$2" = /* && "$3" = /* && "$4" = /* ]] || { echo "usage: $0 /abs/linux-bin /abs/macos-bin /abs/windows-exe /abs/new-out-dir" >&2; exit 2; }
LINUX_BIN=$1; MAC_BIN=$2; WIN_BIN=$3; OUT=$4
[[ -x "$LINUX_BIN" && -x "$MAC_BIN" ]] || { echo 'both binaries must exist and be executable' >&2; exit 2; }
[[ ! -e "$OUT" ]] || { echo "output exists: $OUT" >&2; exit 2; }
if command -v file >/dev/null; then
  file -b "$LINUX_BIN" | grep -q '^ELF' || { echo "not a Linux binary: $LINUX_BIN" >&2; exit 2; }
  file -b "$MAC_BIN" | grep -q 'Mach-O.*arm64' || { echo "not a macOS arm64 binary: $MAC_BIN" >&2; exit 2; }
fi
WORK=$(mktemp -d "${TMPDIR:-/tmp}/seamdeck-assets.XXXXXX")
trap 'rm -rf -- "$WORK"' EXIT
mkdir -p "$OUT" "$WORK/stage"

targz() { # targz BIN NAME
  local d="$WORK/tar-$2"; mkdir -p "$d"
  install -m 0755 "$1" "$d/seamdeck"; cp "$ROOT/LICENSE" "$ROOT/README.md" "$d/"
  tar -czf "$OUT/$2.tar.gz" -C "$d" seamdeck LICENSE README.md
}
targz "$LINUX_BIN" seamdeck-x86_64-unknown-linux-gnu
targz "$MAC_BIN" seamdeck-aarch64-apple-darwin

pack() { # pack OS BIN
  local os=$1 bin=$2 pkg="$WORK/pkg-$1"
  SEAMDECK_BIN=$bin "$ROOT/build/package-harnesses.sh" "$pkg" >"$WORK/pkg-$os.log" 2>&1 || { tail -n 20 "$WORK/pkg-$os.log" >&2; exit 1; }
  for h in antigravity claude-code; do
    rm -rf "$WORK/stage/seamdeck-$h"; cp -R "$pkg/$h" "$WORK/stage/seamdeck-$h"
    (cd "$WORK/stage" && zip -qr -X "$OUT/seamdeck-$h-$os.zip" "seamdeck-$h")
    rm -rf "$WORK/stage/seamdeck-$h"
  done
  cp "$pkg/seamdeck.mcpb" "$OUT/seamdeck-claude-desktop-$os.mcpb"
  (cd "$pkg/codex-plugin" && zip -qr -X "$OUT/seamdeck-codex-$os.zip" .)
  if [[ $os = linux-x64 ]]; then # the Hermes bundle is plain JS/Python: identical on every OS
    (cd "$pkg/hermes" && zip -qr -X "$OUT/seamdeck-hermes-plugin.zip" seamdeck)
  fi
}
pack linux-x64 "$LINUX_BIN"
pack macos-arm64 "$MAC_BIN"

"$ROOT/build/package-vscode.sh" "$OUT/seamdeck.vsix"
"$ROOT/build/package-vscode.sh" "$OUT/seamdeck-win32-x64.vsix" "$WIN_BIN"
cp "$WIN_BIN" "$OUT/seamdeck.exe"
# OpenChamber's Add extension takes a folder or a .zip: the same files as the folder install, at the zip root.
"$ROOT/build/package-openchamber.sh" "$WORK/seamdeck-openchamber" >/dev/null
(cd "$WORK/seamdeck-openchamber" && zip -qr -X "$OUT/seamdeck-openchamber.zip" .)
"$ROOT/build/package-openchamber.sh" "$WORK/openchamber-win" "$WIN_BIN" >/dev/null
(cd "$WORK/openchamber-win" && zip -qr -X "$OUT/seamdeck-openchamber-win32-x64.zip" .)
cp "$ROOT/install.sh" "$OUT/install.sh"
(cd "$OUT" && for f in *; do [[ $f = SHA256SUMS || $f = install.sh ]] || printf '%s\n' "$f"; done | sort |
  while read -r f; do if command -v sha256sum >/dev/null; then sha256sum "$f"; else shasum -a 256 "$f"; fi; done >SHA256SUMS)
ls -l "$OUT" | awk 'NR>1 {printf "%8.1f MB  %s\n", $5/1e6, $9}'
