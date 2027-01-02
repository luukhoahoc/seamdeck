#!/usr/bin/env bash
# Generate a local Cordis overlay for a manager that supports server rows.
set -euo pipefail
if [[ $# -ne 4 ]]; then
  echo "usage: bash $0 /absolute/new-output-dir /absolute/project-root /absolute/seamdeck /absolute/insight.html" >&2
  exit 2
fi
exec node - "$@" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const [out, project, binary, html] = process.argv.slice(2);
const fail = message => { console.error(message); process.exit(2); };
if (![out, project, binary, html].every(path.isAbsolute)) fail('All paths must be absolute.');
if (!fs.existsSync(path.join(project, '.git'))) fail('Project must be the Git repository root.');
fs.accessSync(binary, fs.constants.X_OK);
if (!fs.statSync(binary).isFile()) fail('Expected a Seamdeck executable.');
const asset = fs.statSync(html);
if (!asset.isFile() || asset.size === 0 || asset.size > 512 * 1024) fail('Expected a nonempty Insight HTML asset up to 512 KiB.');
const patch = [{insert: [{
  id: 'mcp-server-seamdeck',
  name: '@deepseek-ai/dsh-mcp-manager/server',
  config: {serverName: 'seamdeck', transport: 'stdio', command: binary, args: ['mcp', '--legacy-insight', '--project', project, '--app-html', html]},
}]}];
// JSON is valid YAML and keeps literal paths as single argv items.
fs.mkdirSync(out, {mode: 0o700});
const overlay = path.join(out, 'cordis.patch.yml');
fs.writeFileSync(overlay, JSON.stringify(patch, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
console.log(overlay);
NODE
