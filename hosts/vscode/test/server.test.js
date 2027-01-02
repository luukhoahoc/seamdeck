'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const test = require('node:test');
const { callCore, hostId, safeUrl, safeWorkspaceFile, validateRpc } = require('../server');

test('maps supported editor names to fixed core host ids', () => {
  assert.equal(hostId('Visual Studio Code'), 'vscode');
  for (const name of ['Cursor', 'VSCodium', 'Kiro', 'Windsurf']) assert.equal(hostId(name), name.toLowerCase());
  assert.equal(hostId('Antigravity IDE'), 'antigravity-ide');
});

test('scopes Compound to the selected workspace and refuses retired methods', () => {
  assert.deepEqual(validateRpc('compound.why', { project: '/elsewhere', selectors: ['src/a.ts'] }, '/repo'), {
    project: '/repo', selectors: ['src/a.ts'],
  });
  assert.throws(() => validateRpc('insight.read', {}, '/repo'), { code: -32601 });
  assert.throws(() => validateRpc('hello', {}, '/repo'), { code: -32601 });
  assert.throws(() => validateRpc('process.exec', {}, '/repo'), { code: -32601 });
});

test('rejects a peer that closes before replying', { timeout: 2500 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sd-peer-'));
  const socketPath = path.join(directory, 's');
  const peer = net.createServer(socket => socket.end());
  await new Promise(resolve => peer.listen(socketPath, resolve));
  t.after(async () => {
    peer.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  await assert.rejects(callCore({ method: 'ping', host: 'vscode', socketPath }));
});

test('requires an HTTP(S) URL', () => {
  assert.equal(safeUrl('https://example.test/path'), 'https://example.test/path');
  assert.equal(safeUrl('file:///etc/passwd'), null);
  assert.equal(safeUrl('javascript:alert(1)'), null);
});

test('opens only regular files contained by the real workspace root', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'seamdeck-vscode-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'inside.txt'), 'ok');
  await fs.writeFile(path.join(base, 'outside.txt'), 'no');
  await fs.symlink(path.join(base, 'outside.txt'), path.join(root, 'escape.txt'));
  assert.equal((await safeWorkspaceFile(root, 'inside.txt')).pathname, path.join(root, 'inside.txt'));
  assert.equal(await safeWorkspaceFile(root, '../outside.txt'), null);
  assert.equal(await safeWorkspaceFile(root, 'escape.txt'), null);
  assert.equal(await safeWorkspaceFile(root, 'missing.txt'), null);
});

test('sends a fixed hello before one validated RPC and gives an actionable socket failure', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'seamdeck-socket-'));
  const socketPath = path.join(directory, 'serve.sock');
  const unix = net.createServer(connection => {
    let buffer = '';
    connection.on('data', chunk => {
      buffer += chunk.toString();
      while (buffer.includes('\n')) {
        const end = buffer.indexOf('\n');
        const request = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (request.method === 'hello') {
          assert.deepEqual(request.params, { host: 'cursor', requires: '>=1.0 <2' });
          connection.write(JSON.stringify({ id: request.id, result: { version: '1.0.0' } }) + '\n');
        } else {
          assert.equal(request.method, 'ping');
          connection.write(JSON.stringify({ id: request.id, result: { seamdeck: '0.3.0' } }) + '\n');
        }
      }
    });
  });
  await new Promise(resolve => unix.listen(socketPath, resolve));
  t.after(async () => {
    await new Promise(resolve => unix.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });
  assert.deepEqual(await callCore({ method: 'ping', params: {}, host: 'cursor', socketPath }), {
    result: { seamdeck: '0.3.0' },
  });
  await assert.rejects(callCore({ method: 'ping', params: {}, host: 'vscode', socketPath: `${socketPath}.missing` }));
});
