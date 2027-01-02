'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createServer, resolveSocket } = require('../service/main');

const TOKEN = 'secret-token';

function post(port, body, { token = TOKEN, method = 'POST', url = '/rpc' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}

/** A fake `seamdeck serve`: answers hello, then echoes the one request it gets. */
async function fakeCore(t, onRequest) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'seamdeck-oc-'));
  const socketPath = path.join(directory, 'serve.sock');
  const hellos = [];
  const unix = net.createServer(connection => {
    let buffer = '';
    connection.on('data', chunk => {
      buffer += chunk.toString();
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const request = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (request.method === 'hello') {
          hellos.push(request.params);
          connection.write(JSON.stringify({ id: request.id, result: { version: '1.0.0' } }) + '\n');
        } else {
          connection.write(JSON.stringify({ id: request.id, ...onRequest(request) }) + '\n');
        }
      }
    });
  });
  await new Promise(resolve => unix.listen(socketPath, resolve));
  t.after(async () => {
    await new Promise(resolve => unix.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { socketPath, hellos };
}

async function serve(t, socketPath) {
  const server = createServer({ token: TOKEN, socketPath });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

test('Windows bundle serves the active project without a daemon', { skip: !process.env.SEAMDECK_OC_PACKAGE }, async t => {
  const root = path.resolve(process.env.SEAMDECK_OC_PACKAGE);
  const manifest = require(path.join(root, 'package.json'));
  assert.equal(manifest.openchamber.contributes.service.permissions, undefined);
  const { createServer } = require(path.join(root, manifest.openchamber.contributes.service.entry));
  const server = createServer({ token: TOKEN });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'seamdeck-oc-'));
  t.after(() => fs.rm(project, { recursive: true, force: true }));
  const ping = await post(port, { method: 'ping', project });
  assert.equal(ping.body.result?.host, 'openchamber', JSON.stringify(ping.body.error));
  assert.equal(ping.body.result.capabilities.write, false);
  const read = await post(port, { method: 'compound.list', params: { project: root }, project });
  assert.deepEqual(read.body.result, { entries: [], legacy_found: false });
  assert.equal((await post(port, { method: 'ping', project }, { token: 'wrong' })).status, 401);
});

test('forwards one command as host "openchamber" and scopes Compound to the open project', async t => {
  const seen = [];
  const { socketPath, hellos } = await fakeCore(t, request => {
    seen.push(request);
    return { result: { ok: true } };
  });
  const port = await serve(t, socketPath);
  const reply = await post(port, { method: 'compound.list', params: { project: '/elsewhere' }, project: '/work/repo' });
  assert.deepEqual(reply, { status: 200, body: { result: { ok: true } } });
  assert.deepEqual(hellos, [{ host: 'openchamber', requires: '>=1.0 <2' }]);
  assert.deepEqual(seen[0].params, { project: '/work/repo' });
});

test('answers insight.projects itself with the open project, and refuses methods off the allow-list', async t => {
  const { socketPath } = await fakeCore(t, () => assert.fail('core must not be reached'));
  const port = await serve(t, socketPath);
  assert.deepEqual((await post(port, { method: 'insight.projects', params: {}, project: '/work/repo' })).body, {
    result: { projects: [{ path: '/work/repo', name: 'repo' }] },
  });
  for (const method of ['process.exec', 'insight.read']) {
    const refused = await post(port, { method, params: {}, project: '/work/repo' });
    assert.equal(refused.body.error.code, -32601);
    assert.equal(refused.body.error.data.kind, 'MethodNotFound');
  }
});

test('passes a core error through with its code and kind', async t => {
  const { socketPath } = await fakeCore(t, () => ({
    error: { code: -32010, message: 'write is off', data: { kind: 'Forbidden' } },
  }));
  const port = await serve(t, socketPath);
  const reply = await post(port, { method: 'work.http', params: {}, project: '/work/repo' });
  assert.deepEqual(reply.body, { error: { code: -32010, message: 'write is off', data: { kind: 'Forbidden' } } });
});

test('needs a project, a token, and a daemon, and says what to do about each', async t => {
  const port = await serve(t, '/nonexistent/serve.sock');
  assert.match((await post(port, { method: 'ping', params: {} })).body.error.message, /Open a project/);
  assert.match((await post(port, { method: 'ping', params: {}, project: '/work/repo' })).body.error.message, /seamdeck serve/);
  assert.equal((await post(port, { method: 'ping' }, { token: 'wrong' })).status, 401);
  assert.equal((await post(port, undefined, { token: null, method: 'GET', url: '/health' })).status, 401);
  assert.deepEqual(await post(port, undefined, { method: 'GET', url: '/health' }), { status: 200, body: { ok: true } });
  assert.equal((await post(port, '{nope', {})).body.error.code, -32700);
});

test('finds the socket: the Settings binding first, else the user runtime dir the host strips', () => {
  assert.equal(resolveSocket({ OPENCHAMBER_SERVICE_SOCKETS: '{"seamdeck":"/bound/serve.sock"}' }, 1000, 'linux'), '/bound/serve.sock');
  assert.equal(resolveSocket({}, 1000, 'linux'), '/run/user/1000/seamdeck/serve.sock');
  assert.equal(resolveSocket({ OPENCHAMBER_SERVICE_SOCKETS: 'not json', XDG_RUNTIME_DIR: '/run/user/7' }, 1000, 'linux'), '/run/user/7/seamdeck/serve.sock');
  assert.equal(resolveSocket({ TMPDIR: '/tmp' }, 501, 'darwin'), path.join(os.tmpdir(), 'seamdeck-501', 'serve.sock'));
});
