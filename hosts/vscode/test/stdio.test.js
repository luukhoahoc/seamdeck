'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { callCore } = require('../server');

const binary = process.env.SEAMDECK_TEST_BINARY;

test('private editor bridge reads the selected project using the packaged CLI', { skip: !binary }, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'Seamdeck Học '));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME']) process.env[key] = home;
  const projectRoot = path.join(home, 'repo with spaces');
  await fs.cp(path.resolve(__dirname, '../../../fixtures/insight-demo'), projectRoot, { recursive: true });
  const requests = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
  ];
  const output = require('node:child_process').execFileSync(binary, ['mcp', '--project', projectRoot], {
    encoding: 'utf8', timeout: 15000,
    input: requests.map(request => JSON.stringify({ jsonrpc: '2.0', ...request }) + '\n').join(''),
  });
  const [init, tools] = output.trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(init.result.serverInfo.name, 'seamdeck');
  const names = tools.result.tools.map(tool => tool.name);
  assert.ok(names.includes('seamdeck_why'));
  assert.ok(!names.includes('seamdeck_gate'));
  const options = { host: 'vscode', projectRoot, binary };
  const ping = await callCore({ ...options, method: 'ping' });
  assert.equal(ping.result.host, 'vscode');
  assert.equal(ping.result.capabilities.write, false);
  const read = await callCore({ ...options, method: 'compound.list', params: { project: home } });
  assert.deepEqual(read.result, { entries: [], legacy_found: true });
  await assert.rejects(callCore({ ...options, method: 'insight.read' }), { code: -32601 });
  await assert.rejects(callCore({ ...options, binary: path.join(home, 'missing.exe'), method: 'ping' }));
});
