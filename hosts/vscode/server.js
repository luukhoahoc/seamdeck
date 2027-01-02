'use strict';

const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const API_RANGE = '>=1.0 <2';
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const RPC_METHODS = new Set([
  'ping', 'os.notify', 'os.copy', 'files.get', 'files.set', 'files.pickDir', 'files.save',
  'work.cli', 'work.http', 'work.upload', 'work.config.get', 'work.config.set',
  'work.config.import', 'work.host.set', 'work.check', 'work.audit.list', 'insight.projects',
  'compound.list', 'compound.forRef', 'compound.why', 'compound.path', 'compound.arch',
  'compound.show', 'compound.refresh', 'compound.record', 'compound.shipPrompt', 'release.check', 'release.repo',
  'insight.language',
]);

function hostId(appName) {
  const name = String(appName || '').toLowerCase();
  if (name.includes('cursor')) return 'cursor';
  if (name.includes('antigravity')) return 'antigravity-ide';
  for (const id of ['windsurf', 'vscodium', 'kiro']) if (name.includes(id)) return id;
  return 'vscode';
}

function socketPath(env = process.env, uid = os.userInfo().uid) {
  const runtime = env.XDG_RUNTIME_DIR;
  return runtime && path.isAbsolute(runtime)
    ? path.join(runtime, 'seamdeck', 'serve.sock')
    : path.join(os.tmpdir(), `seamdeck-${uid}`, 'serve.sock');
}

function validateRpc(method, params, projectRoot) {
  if (typeof method !== 'string' || !RPC_METHODS.has(method)) {
    throw Object.assign(new Error(`Unsupported Seamdeck RPC method: ${String(method)}`), { code: -32601 });
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw Object.assign(new Error('RPC params must be an object'), { code: -32602 });
  }
  const scoped = { ...params };
  if (projectRoot && (method.startsWith('insight.') || method.startsWith('compound.') || method.startsWith('release.') || Object.hasOwn(scoped, 'project'))) {
    scoped.project = projectRoot;
  }
  return scoped;
}

// Never search PATH or the active workspace for an executable. The Windows VSIX owns it.
function privateConnection(binary) {
  const child = require('node:child_process').spawn(binary, ['serve', '--stdio'], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: path.dirname(binary),
  });
  const duplex = require('node:stream').Duplex.from({ readable: child.stdout, writable: child.stdin });
  child.on('error', error => duplex.destroy(error));
  duplex.once('close', () => child.kill());
  return duplex;
}

async function callCore({ method, params, host, projectRoot, socketPath: socket, binary }) {
  params = validateRpc(method, params ?? {}, projectRoot);
  if (!socket && process.platform === 'win32') binary ??= path.join(__dirname, 'server', 'seamdeck.exe');
  const connection = binary ? privateConnection(binary) : net.createConnection(socket ?? socketPath());
  connection.setEncoding('utf8');
  const lines = connection.iterator({ destroyOnReturn: false });
  const timeout = setTimeout(() => connection.destroy(new Error('Seamdeck request timed out')), 29000);
  async function exchange(request) {
    connection.write(`${JSON.stringify(request)}\n`);
    let buffer = '';
    let bytes = 0;
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error('Seamdeck closed the connection before replying');
      bytes += Buffer.byteLength(value);
      if (bytes > MAX_LINE_BYTES) throw new Error('Seamdeck response is too large');
      buffer += value;
      const newline = buffer.indexOf('\n');
      if (newline < 0) continue;
      const reply = JSON.parse(buffer.slice(0, newline));
      if (reply?.id !== request.id) throw new Error('Unexpected reply from Seamdeck');
      return reply;
    }
  }
  try {
    const hello = await exchange({
      jsonrpc: '2.0', id: 'vscode-hello', method: 'hello', params: { host, requires: API_RANGE },
    });
    if (hello.error) return { error: hello.error };
    const reply = await exchange({ jsonrpc: '2.0', id: 1, method, params });
    return reply.error ? { error: reply.error } : { result: reply.result };
  } finally {
    clearTimeout(timeout);
    connection.destroy();
  }
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

async function safeWorkspaceFile(workspaceRoot, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || path.isAbsolute(relativePath)) return null;
  const segments = relativePath.split(/[\\/]/);
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null;
  const root = await require('node:fs/promises').realpath(workspaceRoot);
  const candidate = path.resolve(root, ...segments);
  let real;
  try { real = await require('node:fs/promises').realpath(candidate); } catch { return null; }
  if (real !== root && !real.startsWith(`${root}${path.sep}`)) return null;
  const stat = await require('node:fs/promises').stat(real);
  return stat.isFile() ? pathToFileURL(real) : null;
}

module.exports = { API_RANGE, RPC_METHODS, callCore, hostId, safeUrl, safeWorkspaceFile, socketPath, validateRpc };
