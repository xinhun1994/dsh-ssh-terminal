/**
 * Mock Host half for the `dsh-ssh-terminal` panel preview.
 *
 * Implements every route of CONTRACT.md section 7 in memory — hosts, the PTY
 * session family (including a real `text/event-stream` feed that answers typed
 * commands), the SFTP file family and one generated PNG for the image preview —
 * so the panel can be exercised in a browser without DSH and without SSH.
 *
 * Only used by `test/panel/serve.mjs`; never loaded by the plugin itself.
 */
// @AI-Begin wU4pC 20261104 DSH
import { deflateSync } from 'node:zlib';
import path from 'node:path';

const BASE = '/api/dsh-ssh-terminal';
const SESSION_PROMPT = 'mock@linux:~$ ';

/** Initial host list; mirrors the shape `GET /hosts` returns. */
function initialHosts() {
  return [
    {
      id: 'demo-prod',
      name: '生产 Web 服务器',
      host: '172.80.13.15',
      port: 22,
      user: 'root',
      auth: 'password',
      keyPath: '',
      tags: ['prod', 'web'],
      note: '模拟主机：终端与文件都是假的，可以随便点。',
      passwordConfigured: true,
      passphraseConfigured: false,
      homePath: '/root',
    },
    {
      id: 'demo-dev',
      name: '开发测试机',
      host: '10.0.0.21',
      port: 2222,
      user: 'deploy',
      auth: 'key',
      keyPath: '~/.ssh/id_ed25519',
      tags: ['dev'],
      note: '',
      passwordConfigured: false,
      passphraseConfigured: true,
      homePath: '/home',
    },
    {
      id: 'demo-jump',
      name: '跳板机',
      host: '10.0.0.9',
      port: 22,
      user: 'ops',
      auth: 'agent',
      keyPath: '',
      tags: ['jump'],
      note: '走本机 SSH agent 认证。',
      passwordConfigured: false,
      passphraseConfigured: false,
      homePath: '/root',
    },
  ];
}
// @AI-End wU4pC 20261104 DSH

// @AI-Begin xV5qD 20261104 DSH
/** CRC32 table used by the generated PNG. */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 1 ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1);
    table[index] = value;
  }
  return table;
})();

/** CRC32 of one buffer. */
function crc32(buffer) {
  let value = 0xFFFFFFFF;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xFF] ^ (value >>> 8);
  return (value ^ 0xFFFFFFFF) >>> 0;
}

/** Build one PNG chunk (`length | type | data | crc`). */
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

/**
 * Generate one vertical gradient PNG so the image preview shows something real
 * without shipping a binary fixture.
 * @param width - image width in pixels.
 * @param height - image height in pixels.
 * @returns the encoded PNG.
 */
function gradientPng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    rows[offset] = 0;
    offset += 1;
    for (let x = 0; x < width; x += 1) {
      rows[offset] = Math.round(32 + (x / width) * 180);
      rows[offset + 1] = Math.round(70 + (y / height) * 130);
      rows[offset + 2] = Math.round(160 + Math.sin((x + y) / 18) * 60);
      offset += 3;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
// @AI-End xV5qD 20261104 DSH

// @AI-Begin yW6rE 20261104 DSH
/** Text body used by the fake log file. */
function buildLogText() {
  const lines = [];
  for (let index = 1; index <= 160; index += 1) {
    const level = index % 17 === 0 ? 'ERROR' : (index % 5 === 0 ? 'WARN' : 'INFO');
    lines.push(`${level}  [2026-11-04T10:${String(index % 60).padStart(2, '0')}:00] worker-${index % 4} handled request id=${1000 + index} in ${(index % 40) + 3}ms`);
  }
  return `${lines.join('\n')}\n`;
}

/** Build the mock file tree (path -> node). */
function initialFiles() {
  const tree = new Map();
  const mtime = Date.UTC(2026, 10, 4, 2, 19, 0);
  const addDir = (path) => tree.set(path, { type: 'dir', modeText: 'drwxr-xr-x', mode: 0o040755, mtime });
  const addFile = (path, content, options) => {
    const settings = options ?? {};
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    tree.set(path, {
      type: 'file',
      content: buffer,
      binary: settings.binary === true,
      modeText: settings.modeText ?? '-rw-r--r--',
      mode: 0o100644,
      mtime,
    });
  };
  for (const dir of ['/', '/root', '/root/projects', '/root/.ssh', '/etc', '/etc/nginx', '/var', '/var/log', '/tmp', '/home', '/home/deploy']) {
    addDir(dir);
  }
  addFile('/root/README.md', [
    '# 模拟远端目录',
    '',
    '这是 `dsh-ssh-terminal` 面板的离线预览：文件树全部来自 `test/panel/mock-api.js`，',
    '不会连任何真实主机。',
    '',
    '可以试试：',
    '- 双击文本文件打开预览、切到「编辑」改几行再保存；',
    '- 双击 `photo.png` 看图片预览；',
    '- 把本地文件拖进文件列表测试上传进度。',
    '',
  ].join('\n'));
  addFile('/root/notes.txt', [
    '部署清单（模拟数据）',
    '',
    '1. 拉取镜像 docker pull registry.local/app:1.4.2',
    '2. 备份数据库 /var/lib/app/db.sqlite',
    '3. 滚动重启 app 容器，观察 /var/log/app.log',
    '4. 校验 https://app.example.com/health 返回 ok',
    '',
    '备注：这里的每一条都是写死的假数据。',
    '',
  ].join('\n'));
  addFile('/root/app.log', buildLogText());
  addFile('/root/photo.png', gradientPng(320, 200), { binary: true, modeText: '-rw-r--r--' });
  addFile('/root/data.bin', Buffer.from([0x00, 0x01, 0x02, 0x03, 0xFE, 0xFF, 0x00, 0x10, 0x20, 0x30]), { binary: true });
  addFile('/root/archive.tar.gz', Buffer.concat([Buffer.from([0x1F, 0x8B]), Buffer.alloc(4096, 0x5A)]), { binary: true });
  addFile('/root/projects/panel-ui.md', '# Panel UI\n\n- 三视图：终端 / 文件 / 主机\n- 终端走 SSE，输入走 POST\n');
  addFile('/root/.ssh/authorized_keys', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyForPreviewOnly mock@workstation\n', { modeText: '-rw-------' });
  addFile('/etc/hosts', '127.0.0.1 localhost\n172.80.13.15 mock-linux\n10.0.0.21 dev-box\n');
  addFile('/etc/nginx/nginx.conf', 'user nginx;\nworker_processes auto;\n\nevents {\n  worker_connections 1024;\n}\n\nhttp {\n  include /etc/nginx/mime.types;\n  server {\n    listen 80;\n    location / { proxy_pass http://127.0.0.1:8080; }\n  }\n}\n');
  addFile('/var/log/app.log', 'INFO  app started\nWARN  cache miss\nINFO  ready on :8080\n');
  addFile('/home/deploy/start.sh', '#!/bin/bash\nset -euo pipefail\ndocker compose up -d\n');
  return tree;
}
// @AI-End yW6rE 20261104 DSH

// @AI-Begin zX7sF 20261104 DSH
/** Create the mutable mock state (hosts, sessions, streams and the file tree). */
export function createMockState() {
  return {
    startedAt: Date.now(),
    hosts: initialHosts(),
    files: initialFiles(),
    sessions: new Map(),
    streams: new Map(),
    uploaded: 0,
    png: gradientPng(320, 200),
  };
}

/** Parent directory of one absolute path. */
function parentPathOf(target) {
  const trimmed = String(target ?? '/').replace(/\/+$/, '');
  if (trimmed === '') return '/';
  const cut = trimmed.lastIndexOf('/');
  return cut <= 0 ? '/' : trimmed.slice(0, cut);
}

/** Join one directory and one child name. */
function joinPath(dir, name) {
  const base = String(dir ?? '/').replace(/\/+$/, '');
  return `${base}/${name}`;
}

/** Normalize one absolute path (collapse the trailing slash, keep `/`). */
function normalizePath(target) {
  const text = String(target ?? '/');
  const trimmed = text.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/** JSON helper: write one body with the given status. */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

/** Read the whole request body. */
function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

/** Parse a JSON request body, returning `{}` on any failure. */
async function readJsonBody(request) {
  const buffer = await readBody(request);
  if (buffer.length === 0) return {};
  try {
    const parsed = JSON.parse(buffer.toString('utf8'));
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Bytes size of one tree node. */
function sizeOf(node) {
  if (node === undefined) return 0;
  if (node.type === 'dir') return 0;
  return node.content === undefined ? 0 : node.content.length;
}

/** `FileEntry` for one tree node. */
function entryOf(target, node) {
  return {
    name: target === '/' ? '/' : path.posix.basename(target),
    path: target,
    type: node.type,
    size: sizeOf(node),
    mode: node.mode,
    modeText: node.modeText,
    mtime: node.mtime,
    uid: 0,
    gid: 0,
  };
}
// @AI-End zX7sF 20261104 DSH

// @AI-Begin aY8tG 20261104 DSH
/** Push one SSE frame to every open stream of a session. */
function broadcast(state, sessionId, frame) {
  const listeners = state.streams.get(sessionId);
  if (listeners === undefined) return;
  for (const response of listeners) {
    try {
      response.write(frame);
    } catch {
      listeners.delete(response);
    }
  }
}

/** Push one `data` event (fake terminal output) to a session. */
function emitData(state, sessionId, text) {
  const session = state.sessions.get(sessionId);
  if (session === undefined) return;
  session.cursor += Buffer.byteLength(text, 'utf8');
  broadcast(state, sessionId, `event: data\ndata: ${JSON.stringify({ data: text, cursor: session.cursor })}\n\n`);
}

/** Answer one typed command with canned output (the preview never leaves the box). */
function answerCommand(state, sessionId, typed) {
  const command = String(typed ?? '').replace(/[\r\n]+/g, '').trim();
  emitData(state, sessionId, typed);
  if (command === '') return;
  let output = '';
  if (command === 'ls' || command === 'ls -al' || command === 'ls -l') {
    output = 'README.md  app.log  archive.tar.gz  data.bin  notes.txt  photo.png  projects\r\n';
  } else if (command === 'pwd') {
    output = '/root\r\n';
  } else if (command === 'whoami') {
    output = 'root\r\n';
  } else if (command === 'hostname') {
    output = 'mock-linux\r\n';
  } else if (command === 'uptime') {
    output = ' 10:19:19 up 3 days,  2:04,  1 user,  load average: 0.08, 0.12, 0.09\r\n';
  } else if (command === 'uname' || command === 'uname -a') {
    output = 'Linux mock-linux 6.1.0-mock #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux\r\n';
  } else if (command === 'df -h') {
    output = 'Filesystem      Size  Used Avail Use% Mounted on\r\n/dev/vda1        40G  7.8G   30G  21% /\r\n';
  } else if (command.startsWith('echo ')) {
    output = `${command.slice(5)}\r\n`;
  } else {
    output = `bash: ${command}: 命令已在模拟器中执行（不会真的运行）\r\n`;
  }
  emitData(state, sessionId, `\r\n${output}${SESSION_PROMPT}`);
}

/** Create one fake PTY session. */
function createSession(state, options) {
  const id = `s${Math.floor(Math.random() * 0xFFFFFFFF).toString(16).padStart(8, '0')}`;
  const session = {
    id,
    hostId: options.hostId ?? state.hosts[0]?.id ?? '',
    name: options.name ?? '',
    cols: Number(options.cols) > 0 ? Number(options.cols) : 100,
    rows: Number(options.rows) > 0 ? Number(options.rows) : 30,
    status: 'connected',
    exitCode: null,
    pid: null,
    createdAt: Date.now(),
    cursor: 0,
    interval: 0,
    ticks: 0,
  };
  session.interval = setInterval(() => {
    session.ticks += 1;
    if (session.status !== 'connected') return;
    const banner = session.ticks === 1
      ? 'Welcome to mock Linux 6.1.0-mock (Ubuntu 22.04.4 LTS)\r\nLast login: Tue Nov  4 10:19:01 2026 from 127.0.0.1\r\n\r\n'
      : '';
    emitData(state, id, `${banner}${SESSION_PROMPT}`);
  }, 2500);
  if (typeof session.interval.unref === 'function') session.interval.unref();
  state.sessions.set(id, session);
  return session;
}

/** Serializable snapshot of one session (no buffer contents). */
function snapshotOf(session) {
  return {
    id: session.id,
    hostId: session.hostId,
    name: session.name,
    cols: session.cols,
    rows: session.rows,
    status: session.status,
    exitCode: session.exitCode,
    pid: session.pid,
    createdAt: session.createdAt,
    cursor: session.cursor,
  };
}
// @AI-End aY8tG 20261104 DSH

// @AI-Begin bZ9uH 20261104 DSH
/** `GET /files/list` handler. */
function handleFileList(state, response, url) {
  const host = url.searchParams.get('host') ?? '';
  const target = normalizePath(url.searchParams.get('path') ?? '/root');
  const node = state.files.get(target);
  if (node === undefined) {
    sendJson(response, 200, { ok: true, path: target, parent: parentPathOf(target), entries: [], truncated: false, total: 0, error: `目录不存在：${target}` });
    return;
  }
  if (node.type !== 'dir') {
    sendJson(response, 200, { ok: true, path: target, parent: parentPathOf(target), entries: [], truncated: false, total: 0, error: `不是目录：${target}` });
    return;
  }
  const entries = [];
  for (const [entryPath, entry] of state.files.entries()) {
    if (entryPath === '/') continue;
    if (parentPathOf(entryPath) !== target) continue;
    entries.push(entryOf(entryPath, entry));
  }
  entries.sort((left, right) => {
    const leftDir = left.type === 'dir' ? 0 : 1;
    const rightDir = right.type === 'dir' ? 0 : 1;
    if (leftDir !== rightDir) return leftDir - rightDir;
    return left.name.localeCompare(right.name);
  });
  void host;
  sendJson(response, 200, {
    ok: true,
    path: target,
    parent: parentPathOf(target),
    entries,
    truncated: false,
    total: entries.length,
  });
}

/** `GET /files/read` handler (1-based `offset` line, like the Host half). */
function handleFileRead(state, response, url) {
  const target = normalizePath(url.searchParams.get('path') ?? '');
  const node = state.files.get(target);
  if (node === undefined || node.type === 'dir') {
    sendJson(response, 404, { ok: false, error: `文件不存在：${target}` });
    return;
  }
  const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get('limit')) || 2000));
  const requested = Number(url.searchParams.get('offset')) || 0;
  const size = sizeOf(node);
  if (node.binary === true) {
    sendJson(response, 200, {
      ok: true,
      path: target,
      size,
      modeText: node.modeText,
      mtime: node.mtime,
      binary: true,
      encoding: 'binary',
      offset: 0,
      limit,
      totalLines: null,
      text: '',
      truncated: false,
    });
    return;
  }
  const text = node.content.toString('utf8');
  const lines = text.split('\n');
  const totalLines = lines.length;
  const startIndex = requested > 1 ? Math.min(lines.length, requested - 1) : 0;
  const slice = lines.slice(startIndex, startIndex + limit);
  sendJson(response, 200, {
    ok: true,
    path: target,
    size,
    modeText: node.modeText,
    mtime: node.mtime,
    binary: false,
    encoding: 'utf-8',
    offset: startIndex + 1,
    limit,
    totalLines,
    text: slice.join('\n'),
    truncated: startIndex + limit < totalLines,
  });
}

/** `GET /files/raw` handler: inline bytes, or an attachment with `?download=1`. */
function handleFileRaw(state, response, url) {
  const target = normalizePath(url.searchParams.get('path') ?? '');
  const node = state.files.get(target);
  if (node === undefined || node.type === 'dir') {
    sendJson(response, 404, { ok: false, error: `文件不存在：${target}` });
    return;
  }
  const extension = path.posix.extname(target).toLowerCase();
  const imageTypes = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
  };
  const contentType = imageTypes[extension] ?? 'application/octet-stream';
  const headers = {
    'content-type': contentType,
    'content-length': node.content.length,
    'cache-control': 'no-store',
  };
  if (url.searchParams.get('download') === '1') {
    const name = path.posix.basename(target);
    headers['content-disposition'] = `attachment; filename="${name}"`;
  }
  response.writeHead(200, headers);
  response.end(node.content);
}
// @AI-End bZ9uH 20261104 DSH

// @AI-Begin cA3vJ 20261104 DSH
/** `GET /terminal/stream` handler: SSE with 15s heartbeats. */
function handleStream(state, request, response, url) {
  const host = url.searchParams.get('host') ?? '';
  const requestedSession = url.searchParams.get('session') ?? '';
  let session = requestedSession === '' ? undefined : state.sessions.get(requestedSession);
  if (session === undefined) {
    session = createSession(state, {
      hostId: host,
      cols: url.searchParams.get('cols'),
      rows: url.searchParams.get('rows'),
      name: url.searchParams.get('name') ?? '',
    });
  }
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  response.write('retry: 3000\n\n');
  response.write(`event: hello\ndata: ${JSON.stringify({
    session: session.id,
    cursor: session.cursor,
    host: session.hostId,
    cols: session.cols,
    rows: session.rows,
  })}\n\n`);

  const listeners = state.streams.get(session.id) ?? new Set();
  listeners.add(response);
  state.streams.set(session.id, listeners);

  const since = Number(url.searchParams.get('since'));
  if (Number.isFinite(since) && since > 0 && since < session.cursor) {
    response.write(`event: data\ndata: ${JSON.stringify({ data: `${SESSION_PROMPT}`, cursor: session.cursor })}\n\n`);
  }

  const heartbeat = setInterval(() => {
    try {
      response.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 15000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  request.on('close', () => {
    clearInterval(heartbeat);
    listeners.delete(response);
  });
}
// @AI-End cA3vJ 20261104 DSH

// @AI-Begin dD4wK 20261104 DSH
/**
 * Route one `/api/dsh-ssh-terminal/**` request against the in-memory mock.
 * @param request - Node request.
 * @param response - Node response.
 * @param url - parsed request URL.
 * @param state - state from {@link createMockState}.
 * @returns true when the route was handled.
 */
export async function handleApi(request, response, url, state) {
  const route = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : url.pathname;
  const method = request.method ?? 'GET';

  if (method === 'GET' && route === '/health') {
    sendJson(response, 200, {
      ok: true,
      plugin: 'dsh-ssh-terminal',
      version: '0.1.0-mock',
      uptimeMs: Date.now() - state.startedAt,
      hosts: state.hosts.length,
      sessions: state.sessions.size,
      store: { file: '(mock memory)', migrated: false },
      sshAvailable: false,
      warnings: ['面板预览模式：所有数据都来自 test/panel/mock-api.js'],
    });
    return true;
  }

  if (method === 'GET' && route === '/hosts') {
    sendJson(response, 200, { ok: true, hosts: state.hosts });
    return true;
  }

  if (method === 'POST' && route === '/hosts/save') {
    const body = await readJsonBody(request);
    const name = String(body.name ?? '').trim();
    const address = String(body.host ?? '').trim();
    if (name === '' || address === '') {
      sendJson(response, 400, { ok: false, error: '名称和地址不能为空' });
      return true;
    }
    const id = typeof body.id === 'string' && body.id !== ''
      ? body.id
      : `h${Math.floor(Math.random() * 0xFFFFFF).toString(16).padStart(6, '0')}`;
    const previous = state.hosts.find((host) => host.id === id);
    const record = {
      id,
      name,
      host: address,
      port: Number(body.port) || 22,
      user: String(body.user ?? ''),
      auth: ['password', 'key', 'agent'].includes(body.auth) ? body.auth : 'password',
      keyPath: typeof body.keyPath === 'string' ? body.keyPath : '',
      tags: Array.isArray(body.tags) ? body.tags.filter((tag) => typeof tag === 'string' && tag !== '') : [],
      note: typeof body.note === 'string' ? body.note : '',
      passwordConfigured: body.clearPassword === true
        ? false
        : (typeof body.password === 'string' && body.password !== '') || previous?.passwordConfigured === true,
      passphraseConfigured: (typeof body.passphrase === 'string' && body.passphrase !== '')
        || previous?.passphraseConfigured === true,
      homePath: previous?.homePath ?? '/',
    };
    state.hosts = previous === undefined
      ? [...state.hosts, record]
      : state.hosts.map((host) => (host.id === id ? record : host));
    sendJson(response, 200, { ok: true, host: record });
    return true;
  }

  if (method === 'POST' && route === '/hosts/delete') {
    const body = await readJsonBody(request);
    const id = String(body.id ?? '');
    const before = state.hosts.length;
    state.hosts = state.hosts.filter((host) => host.id !== id);
    if (state.hosts.length === before) {
      sendJson(response, 404, { ok: false, error: `主机不存在：${id}` });
      return true;
    }
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (method === 'POST' && route === '/hosts/test') {
    const body = await readJsonBody(request);
    const id = String(body.id ?? '');
    const host = state.hosts.find((item) => item.id === id);
    if (host === undefined) {
      sendJson(response, 404, { ok: false, error: `主机不存在：${id}` });
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 260));
    sendJson(response, 200, {
      ok: true,
      message: '连接成功（模拟）',
      latencyMs: 24 + Math.round(Math.random() * 60),
      serverVersion: 'OpenSSH_8.4p1',
      platform: 'Linux 6.1.0-mock x86_64',
      hostname: host.host,
      user: host.user,
    });
    return true;
  }
  // @AI-End dD4wK 20261104 DSH

  // @AI-Begin eE5xL 20261104 DSH
  if (method === 'POST' && route === '/terminal/open') {
    const body = await readJsonBody(request);
    const session = createSession(state, {
      hostId: String(body.host ?? ''),
      cols: body.cols,
      rows: body.rows,
      name: typeof body.name === 'string' ? body.name : '',
    });
    sendJson(response, 200, {
      ok: true,
      session: snapshotOf(session),
      banner: 'Welcome to mock Linux 6.1.0-mock (Ubuntu 22.04.4 LTS)',
    });
    return true;
  }

  if (method === 'GET' && route === '/terminal/sessions') {
    sendJson(response, 200, { ok: true, sessions: [...state.sessions.values()].map(snapshotOf) });
    return true;
  }

  if (method === 'POST' && route === '/terminal/input') {
    const body = await readJsonBody(request);
    const sessionId = String(body.session ?? '');
    const data = typeof body.data === 'string' ? body.data : '';
    if (state.sessions.has(sessionId) !== true) {
      sendJson(response, 404, { ok: false, error: '会话不存在或已关闭' });
      return true;
    }
    answerCommand(state, sessionId, data);
    sendJson(response, 200, { ok: true, bytes: Buffer.byteLength(data, 'utf8') });
    return true;
  }

  if (method === 'POST' && route === '/terminal/resize') {
    const body = await readJsonBody(request);
    const session = state.sessions.get(String(body.session ?? ''));
    if (session === undefined) {
      sendJson(response, 404, { ok: false, error: '会话不存在或已关闭' });
      return true;
    }
    session.cols = Math.max(20, Math.min(500, Number(body.cols) || session.cols));
    session.rows = Math.max(5, Math.min(200, Number(body.rows) || session.rows));
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (method === 'POST' && route === '/terminal/close') {
    const body = await readJsonBody(request);
    const session = state.sessions.get(String(body.session ?? ''));
    if (session !== undefined) {
      session.status = 'closed';
      clearInterval(session.interval);
      broadcast(state, session.id, `event: exit\ndata: ${JSON.stringify({ exitCode: 0 })}\n\n`);
      state.streams.delete(session.id);
      state.sessions.delete(session.id);
    }
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (method === 'GET' && route === '/terminal/stream') {
    handleStream(state, request, response, url);
    return true;
  }
  // @AI-End eE5xL 20261104 DSH

  // @AI-Begin fF6yM 20261104 DSH
  if (method === 'GET' && route === '/files/list') {
    handleFileList(state, response, url);
    return true;
  }

  if (method === 'GET' && route === '/files/read') {
    handleFileRead(state, response, url);
    return true;
  }

  if (method === 'GET' && route === '/files/raw') {
    handleFileRaw(state, response, url);
    return true;
  }

  if (method === 'POST' && route === '/files/write') {
    const body = await readJsonBody(request);
    const target = normalizePath(body.path ?? '');
    const node = state.files.get(target);
    const text = typeof body.text === 'string' ? body.text : '';
    if (node === undefined) {
      sendJson(response, 404, { ok: false, error: `文件不存在：${target}` });
      return true;
    }
    node.content = Buffer.from(text, 'utf8');
    node.binary = false;
    node.mtime = Date.now();
    sendJson(response, 200, { ok: true, path: target, size: node.content.length });
    return true;
  }

  if (method === 'POST' && route === '/files/upload') {
    const target = normalizePath(url.searchParams.get('path') ?? '');
    const buffer = await readBody(request);
    if (target === '/' || parentPathOf(target) === '') {
      sendJson(response, 400, { ok: false, error: '上传路径不合法' });
      return true;
    }
    const parent = parentPathOf(target);
    const parentNode = state.files.get(parent);
    if (parentNode === undefined || parentNode.type !== 'dir') {
      sendJson(response, 409, { ok: false, error: `目录不存在：${parent}` });
      return true;
    }
    const overwrite = url.searchParams.get('overwrite') === '1';
    if (state.files.has(target) && overwrite !== true) {
      sendJson(response, 409, { ok: false, error: `文件已存在：${target}` });
      return true;
    }
    state.uploaded += 1;
    state.files.set(target, {
      type: 'file',
      content: buffer,
      binary: true,
      modeText: '-rw-r--r--',
      mode: 0o100644,
      mtime: Date.now(),
    });
    sendJson(response, 200, { ok: true, path: target, size: buffer.length });
    return true;
  }

  if (method === 'POST' && route === '/files/mkdir') {
    const body = await readJsonBody(request);
    const target = normalizePath(body.path ?? '');
    if (state.files.has(target)) {
      sendJson(response, 409, { ok: false, error: `同名文件或目录已存在：${target}` });
      return true;
    }
    const parent = state.files.get(parentPathOf(target));
    if (parent === undefined || parent.type !== 'dir') {
      sendJson(response, 409, { ok: false, error: `父目录不存在：${parentPathOf(target)}` });
      return true;
    }
    state.files.set(target, { type: 'dir', modeText: 'drwxr-xr-x', mode: 0o040755, mtime: Date.now() });
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (method === 'POST' && route === '/files/rename') {
    const body = await readJsonBody(request);
    const from = normalizePath(body.from ?? '');
    const to = normalizePath(body.to ?? '');
    const node = state.files.get(from);
    if (node === undefined) {
      sendJson(response, 404, { ok: false, error: `文件不存在：${from}` });
      return true;
    }
    if (state.files.has(to) && to !== from) {
      sendJson(response, 409, { ok: false, error: `目标已存在：${to}` });
      return true;
    }
    state.files.set(to, node);
    state.files.delete(from);
    for (const key of [...state.files.keys()]) {
      if (key.startsWith(`${from}/`)) {
        state.files.set(`${to}${key.slice(from.length)}`, state.files.get(key));
        state.files.delete(key);
      }
    }
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (method === 'POST' && route === '/files/remove') {
    const body = await readJsonBody(request);
    const target = normalizePath(body.path ?? '');
    const node = state.files.get(target);
    if (node === undefined) {
      sendJson(response, 404, { ok: false, error: `文件不存在：${target}` });
      return true;
    }
    const recursive = body.recursive === true;
    let removed = 0;
    if (node.type === 'dir') {
      const children = [...state.files.keys()].filter((key) => key.startsWith(`${target}/`));
      if (children.length > 0 && recursive !== true) {
        sendJson(response, 409, { ok: false, error: '目录不为空，需要 recursive:true' });
        return true;
      }
      for (const key of children) {
        state.files.delete(key);
        removed += 1;
      }
    }
    state.files.delete(target);
    removed += 1;
    sendJson(response, 200, { ok: true, removed });
    return true;
  }
  // @AI-End fF6yM 20261104 DSH

  sendJson(response, 404, { ok: false, error: `mock 未实现的路由：${method} ${route}` });
  return true;
}
// @AI-End xV5qD 20261104 DSH
