// @AI-Begin tW3nF 20261104 DSH
/**
 * End-to-end integration run against a real Linux host.
 *
 * Unlike the unit suites, this script mounts the *real* plugin (`index.js` with
 * the real ssh2 / SFTP / PTY code) behind a minimal Host stub, then drives it
 * exactly the way the model and the panel would: host routes first, then every
 * `ssh_*` tool, plus the SSE terminal stream.
 *
 * Host credentials come from `SSH_E2E_HOST` / `SSH_E2E_USER` / `SSH_E2E_PASSWORD`
 * (or `SSH_E2E_PORT`, default 22). When those are absent it falls back to the
 * legacy `<DSH_HOME>/dsh-ssh.json` file, which is what the plugin's one-time
 * import reads anyway.
 *
 * Everything remote happens under a single `/tmp/dsh-ssh-e2e-<rand>` folder that
 * is removed at the end.
 *
 * Run: node test/manual/e2e-real-host.mjs
 */

import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { apply } from '../../index.js';
// @AI-End tW3nF 20261104 DSH

// @AI-Begin nB7qE 20261104 DSH
/**
 * Load the installed DSH tool-registry validators (the exact code DSH runs when
 * a model calls a tool). Returns null when this machine has no profile, in which
 * case the schema validation below is skipped.
 * @returns the module namespace, or null.
 */
async function loadValidators() {
  const candidates = [];
  if (typeof process.env.DSH_TOOLS_LIB === 'string' && process.env.DSH_TOOLS_LIB !== '') {
    candidates.push(process.env.DSH_TOOLS_LIB);
  }
  candidates.push(join(homedir(), '.dsh', 'profiles', 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js'));
  for (const candidate of candidates) {
    try {
      return await import(pathToFileURL(candidate).href);
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

/** Validators from the installed profile, or null when unavailable. */
const validators = await loadValidators();
// @AI-End nB7qE 20261104 DSH

// @AI-Begin bQ9sK 20261104 DSH
let passed = 0;
const failures = [];

/**
 * Run one integration step and record the outcome.
 * @param name - step name.
 * @param task - async body returning a short detail string.
 */
async function step(name, task) {
  const startedAt = Date.now();
  try {
    const detail = await task();
    passed += 1;
    console.log('PASS ' + name + ' (' + (Date.now() - startedAt) + ' ms)' + (detail ? ' — ' + detail : ''));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push({ name, message });
    console.log('FAIL ' + name + ' — ' + message);
  }
}

/** @returns the process failure state after the run. */
function summarize() {
  console.log('\n通过 ' + passed + ' 项，失败 ' + failures.length + ' 项');
  for (const failure of failures) console.log('- ' + failure.name + '：' + failure.message);
  if (failures.length > 0) process.exitCode = 1;
}

/**
 * Read the legacy host file when the environment does not provide a host.
 * @returns `{ host, port, user, password }` or null.
 */
async function legacyTarget() {
  const fromEnv = {
    host: process.env.SSH_E2E_HOST ?? '',
    user: process.env.SSH_E2E_USER ?? '',
    password: process.env.SSH_E2E_PASSWORD ?? '',
    port: Number.parseInt(process.env.SSH_E2E_PORT ?? '22', 10),
  };
  if (fromEnv.host !== '' && fromEnv.user !== '') return fromEnv;
  const dshHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, 'dsh-ssh.json'), 'utf8'));
    const first = Array.isArray(parsed?.hosts) ? parsed.hosts[0] : undefined;
    if (first === undefined) return null;
    return {
      host: String(first.host ?? ''),
      port: Number(first.port ?? 22),
      user: String(first.user ?? 'root'),
      password: String(first.auth?.password ?? ''),
    };
  } catch {
    return null;
  }
}

/**
 * Build one minimal Node request for a route handler.
 * @param options - `{ url, method, body, headers }`.
 * @returns the fake request.
 */
function fakeRequest(options = {}) {
  const listeners = new Map();
  const chunks = [];
  if (options.body !== undefined) {
    chunks.push(Buffer.from(typeof options.body === 'string' ? options.body : JSON.stringify(options.body), 'utf8'));
  }
  return {
    url: options.url ?? '/',
    method: options.method ?? 'GET',
    headers: { host: '127.0.0.1:1234', ...(options.headers ?? {}) },
    socket: { remoteAddress: '127.0.0.1' },
    on(event, listener) {
      listeners.set(event, listener);
      return this;
    },
    once(event, listener) {
      listeners.set(event, listener);
      return this;
    },
    pipe(target) {
      for (const chunk of chunks) target.write(chunk);
      target.end();
      return target;
    },
    destroy() {},
    start() {
      const onData = listeners.get('data');
      const onEnd = listeners.get('end');
      for (const chunk of chunks) if (onData !== undefined) onData(chunk);
      if (onEnd !== undefined) onEnd();
    },
  };
}

/**
 * Build one fake response on top of a real `Writable`, so `stream.pipe(res)`
 * behaves exactly like it does against a real `http.ServerResponse`.
 * @param options - `{ onWrite, onEnd }`.
 * @returns the fake response.
 */
function fakeResponse(options = {}) {
  const chunks = [];
  const response = new Writable({
    write(chunk, _encoding, callback) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      chunks.push(text);
      if (typeof options.onWrite === 'function') options.onWrite(text);
      callback();
    },
    final(callback) {
      if (typeof options.onEnd === 'function') options.onEnd();
      callback();
    },
  });
  response.status = 0;
  response.headers = {};
  response.chunks = chunks;
  Object.defineProperty(response, 'written', {
    get: () => chunks.join(''),
  });
  response.writeHead = (status, headers) => {
    response.status = status;
    response.headers = { ...headers };
    return response;
  };
  response.flushHeaders = () => {};
  return response;
}
// @AI-End bQ9sK 20261104 DSH

// @AI-Begin mR6yH 20261104 DSH
/**
 * Mount the plugin behind a Host stub.
 * @param hostsFile - host list path.
 * @returns `{ tools, routes, keys, dispose }`.
 */
function mount(hostsFile) {
  const tools = new Map();
  const routes = new Map();
  const secrets = new Map();
  const keys = [];
  const disposers = [];
  const credentials = {
    async resolve(ref) {
      return secrets.has(ref) ? { value: secrets.get(ref), source: 'stored' } : undefined;
    },
    async set(ref, value) {
      secrets.set(ref, value);
    },
    async unset(ref) {
      secrets.delete(ref);
    },
  };
  const ctx = {
    logger: null,
    get: (name) => (name === 'credentials' ? credentials : undefined),
    tools: { register: (definition) => tools.set(definition.name, definition) },
    webServer: {
      register: (entry) => {
        routes.set(entry.path, entry);
        return () => routes.delete(entry.path);
      },
    },
    effect: (setup) => {
      const dispose = setup();
      if (typeof dispose === 'function') disposers.push(dispose);
    },
  };
  apply(ctx, { hostsFile, maxSessions: 4, idleMs: 60000 });
  return {
    tools,
    routes,
    keys,
    async dispose() {
      for (const dispose of disposers.reverse()) {
        try {
          await dispose();
        } catch {
          // Best effort: the plugin already logged it.
        }
      }
    },
  };
}

/**
 * Call one registered JSON route.
 * @param routes - route map.
 * @param target - path with optional query string.
 * @param options - `{ method, body }`.
 * @returns `{ status, body }`.
 */
async function callRoute(routes, target, options = {}) {
  const entry = routes.get(String(target).split('?')[0]);
  if (entry === undefined) throw new Error('路由未注册：' + target);
  const req = fakeRequest({ ...options, url: String(target) });
  const res = fakeResponse();
  const pending = Promise.resolve(entry.handler(req, res));
  if (options.body !== undefined) req.start();
  await pending;
  let body;
  try {
    body = JSON.parse(res.written);
  } catch {
    body = res.written;
  }
  return { status: res.status, body, response: res };
}

/**
 * Run one tool by name **and validate its real result against its declared
 * output schema** with the runtime's own validator. That is the check DSH
 * performs when a model calls the tool, so it catches values that leak fields
 * the schema does not declare (`additionalProperties: false`).
 * @param tools - tool map.
 * @param name - tool name.
 * @param args - tool arguments.
 * @returns the tool value.
 */
async function runTool(tools, name, args) {
  const definition = tools.get(name);
  if (definition === undefined) throw new Error('工具未注册：' + name);
  const value = await definition.execute(args);
  if (validators !== null) {
    const violations = validators.validateJsonSchemaValue(definition.output.schema, value);
    if (violations.length > 0) {
      throw new Error('工具 ' + name + ' 的返回值不符合声明的 output schema：' + violations.join('；'));
    }
  }
  const rendered = definition.output.render(args, value);
  if (!Array.isArray(rendered) || rendered.length === 0 || typeof rendered[0]?.text !== 'string') {
    throw new Error('工具 ' + name + ' 的 render 没有返回文本内容');
  }
  return value;
}
// @AI-End mR6yH 20261104 DSH

// @AI-Begin cV4pL 20261104 DSH
const target = await legacyTarget();
if (target === null || target.host === '' || target.password === '') {
  console.log('SKIP 没有可用的真实主机（设置 SSH_E2E_HOST / SSH_E2E_USER / SSH_E2E_PASSWORD 或准备 <DSH_HOME>/dsh-ssh.json）');
  process.exit(0);
}

const root = await mkdtemp(join(tmpdir(), 'dsh-ssh-terminal-e2e-'));
const hostsFile = join(root, 'hosts.json');
const remoteDir = '/tmp/dsh-ssh-e2e-' + Math.random().toString(36).slice(2, 10);
console.log('目标主机 ' + target.user + '@' + target.host + ':' + target.port + '，远端目录 ' + remoteDir);
console.log('工具返回值 schema 校验：' + (validators === null ? '未找到 @deepseek-ai/dsh-tools（跳过）' : '使用已安装的 dsh-tools 校验器') + '\n');

const plugin = mount(hostsFile);
let sessionId = '';

try {
  await step('health 路由', async () => {
    const health = await callRoute(plugin.routes, '/api/dsh-ssh-terminal/health');
    if (health.status !== 200) throw new Error('状态码 ' + health.status);
    if (health.body.ok !== true) throw new Error('health 未返回 ok');
    return 'version ' + health.body.version + '，路由 ' + plugin.routes.size + ' 条';
  });

  await step('保存主机（密码进凭据）', async () => {
    const saved = await callRoute(plugin.routes, '/api/dsh-ssh-terminal/hosts/save', {
      method: 'POST',
      body: {
        name: 'e2e-' + target.host,
        host: target.host,
        port: target.port,
        user: target.user,
        auth: 'password',
        password: target.password,
        tags: 'e2e',
      },
    });
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body));
    if (saved.body.host.passwordConfigured !== true) throw new Error('未标记密码已配置');
    if (JSON.stringify(saved.body).includes(target.password)) throw new Error('响应里出现了明文密码');
    return 'id ' + saved.body.host.id;
  });

  await step('ssh_list_hosts', async () => {
    const value = await runTool(plugin.tools, 'ssh_list_hosts', {});
    const mine = value.hosts.find((host) => host.name === 'e2e-' + target.host);
    if (mine === undefined) throw new Error('列表里没有本次新增的主机：' + value.hosts.map((host) => host.name).join(','));
    if (mine.passwordConfigured !== true) throw new Error('密码状态未标记');
    return value.hosts.length + ' 个主机（含旧版导入）';
  });

  await step('ssh_test_connection', async () => {
    const value = await runTool(plugin.tools, 'ssh_test_connection', { host: 'e2e-' + target.host });
    if (value.ok !== true) throw new Error(value.message ?? '连接失败');
    return value.platform + ' / ' + value.hostname + ' / ' + value.latencyMs + ' ms';
  });

  await step('ssh_exec（uname + 退出码）', async () => {
    const value = await runTool(plugin.tools, 'ssh_exec', { host: 'e2e-' + target.host, command: 'echo hello-e2e; uname -s' });
    if (value.ok !== true) throw new Error('退出码 ' + value.code);
    if (!value.stdout.includes('hello-e2e')) throw new Error('stdout 不符合预期：' + value.stdout);
    return value.stdout.trim().replace(/\n/g, ' | ');
  });

  await step('ssh_exec（非零退出码透传）', async () => {
    const value = await runTool(plugin.tools, 'ssh_exec', { host: 'e2e-' + target.host, command: 'exit 7' });
    if (value.ok !== false) throw new Error('期望失败却成功');
    if (value.code !== 7) throw new Error('退出码应为 7，实际 ' + value.code);
    return 'code 7';
  });

  await step('ssh_file_op mkdir（远端工作目录）', async () => {
    const value = await runTool(plugin.tools, 'ssh_file_op', { host: 'e2e-' + target.host, op: 'mkdir', path: remoteDir });
    if (value.ok !== true) throw new Error('mkdir 失败');
    return remoteDir;
  });

  await step('ssh_write_file（写文本文件）', async () => {
    const value = await runTool(plugin.tools, 'ssh_write_file', {
      host: 'e2e-' + target.host,
      path: remoteDir + '/hello.txt',
      text: '第一行\nsecond line\nthird line\n',
      confirm: true,
    });
    if (value.ok !== true) throw new Error(JSON.stringify(value));
    return value.path + '（' + value.size + ' 字节）';
  });

  await step('ssh_read_file（按行读取）', async () => {
    const value = await runTool(plugin.tools, 'ssh_read_file', { host: 'e2e-' + target.host, path: remoteDir + '/hello.txt', offset: 2, limit: 2 });
    if (value.binary === true) throw new Error('被判定为二进制');
    if (!value.text.includes('second line')) throw new Error('内容不符合预期：' + value.text);
    return JSON.stringify(value.text.trim());
  });

  await step('ssh_list_dir（列远端目录）', async () => {
    const value = await runTool(plugin.tools, 'ssh_list_dir', { host: 'e2e-' + target.host, path: remoteDir });
    const names = value.entries.map((entry) => entry.name);
    if (!names.includes('hello.txt')) throw new Error('没看到 hello.txt：' + names.join(','));
    return value.entries.length + ' 项';
  });

  await step('ssh_file_op stat / rename', async () => {
    const stat = await runTool(plugin.tools, 'ssh_file_op', { host: 'e2e-' + target.host, op: 'stat', path: remoteDir + '/hello.txt' });
    if (stat.entry === undefined || stat.entry.type !== 'file') throw new Error('stat 结果异常');
    const renamed = await runTool(plugin.tools, 'ssh_file_op', {
      host: 'e2e-' + target.host,
      op: 'rename',
      path: remoteDir + '/hello.txt',
      to: remoteDir + '/renamed.txt',
    });
    if (renamed.ok !== true) throw new Error('rename 失败');
    return stat.entry.modeText + ' → renamed.txt';
  });

  await step('ssh_upload（本机 → 远端）', async () => {
    const localPath = join(root, 'upload.txt');
    await writeFile(localPath, 'uploaded by e2e\n', 'utf8');
    const value = await runTool(plugin.tools, 'ssh_upload', {
      host: 'e2e-' + target.host,
      localPath,
      remotePath: remoteDir + '/uploaded.txt',
    });
    if (value.ok !== true) throw new Error(JSON.stringify(value));
    return value.bytes + ' 字节';
  });

  await step('ssh_upload 后远端内容正确', async () => {
    const value = await runTool(plugin.tools, 'ssh_exec', {
      host: 'e2e-' + target.host,
      command: 'cat ' + remoteDir + '/uploaded.txt',
    });
    if (!value.stdout.includes('uploaded by e2e')) throw new Error('远端内容不对：' + value.stdout);
    return value.stdout.trim();
  });

  await step('ssh_download（远端 → 本机）', async () => {
    const localPath = join(root, 'downloaded.txt');
    const value = await runTool(plugin.tools, 'ssh_download', {
      host: 'e2e-' + target.host,
      remotePath: remoteDir + '/uploaded.txt',
      localPath,
    });
    if (value.ok !== true) throw new Error(JSON.stringify(value));
    const text = await readFile(localPath, 'utf8');
    if (!text.includes('uploaded by e2e')) throw new Error('本地内容不对：' + text);
    return value.bytes + ' 字节';
  });

  await step('ssh_terminal_open（PTY 会话）', async () => {
    const value = await runTool(plugin.tools, 'ssh_terminal_open', { host: 'e2e-' + target.host, cols: 100, rows: 30 });
    if (typeof value.sessionId !== 'string' || value.sessionId === '') throw new Error('没有会话 id');
    sessionId = value.sessionId;
    return value.sessionId + ' 状态 ' + value.status;
  });

  await step('ssh_terminal_send（cd + pwd 保持状态）', async () => {
    const cd = await runTool(plugin.tools, 'ssh_terminal_send', { sessionId, text: 'cd ' + remoteDir, submit: true, waitMs: 2500 });
    if (cd.ok !== true) throw new Error('写入失败');
    const pwd = await runTool(plugin.tools, 'ssh_terminal_send', { sessionId, text: 'pwd', submit: true, waitMs: 2500 });
    if (!pwd.output.includes(remoteDir)) throw new Error('会话没有保持目录：' + pwd.output);
    return 'pwd → ' + remoteDir;
  });

  await step('ssh_terminal_read（按游标续读）', async () => {
    const first = await runTool(plugin.tools, 'ssh_terminal_read', { sessionId });
    const second = await runTool(plugin.tools, 'ssh_terminal_read', { sessionId, since: first.cursor });
    if (second.cursor < first.cursor) throw new Error('游标回退');
    return 'cursor ' + first.cursor + ' → ' + second.cursor;
  });

  await step('terminal SSE 流（hello + data）', async () => {
    const chunks = [];
    const req = fakeRequest({ url: '/api/dsh-ssh-terminal/terminal/stream?session=' + encodeURIComponent(sessionId) });
    const res = fakeResponse({ onWrite: (text) => chunks.push(text) });
    const entry = plugin.routes.get('/api/dsh-ssh-terminal/terminal/stream');
    await entry.handler(req, res);
    const written = chunks.join('');
    if (!written.includes('event: hello')) throw new Error('没有 hello 事件：' + written.slice(0, 200));
    if (!String(res.headers['content-type'] ?? '').startsWith('text/event-stream')) {
      throw new Error('content-type 不是 text/event-stream：' + res.headers['content-type']);
    }
    await runTool(plugin.tools, 'ssh_terminal_send', { sessionId, text: 'echo sse-probe', submit: true, waitMs: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const after = chunks.join('');
    if (!after.includes('sse-probe')) throw new Error('SSE 没有推送新输出：' + after.slice(-300));
    res.destroy();
    return 'hello + ' + (after.match(/event: data/g) ?? []).length + ' 个 data 事件';
  });

  await step('files/read 路由（面板预览）', async () => {
    const answer = await callRoute(plugin.routes, '/api/dsh-ssh-terminal/files/read?host=e2e-' + encodeURIComponent(target.host) + '&path=' + encodeURIComponent(remoteDir + '/renamed.txt'));
    if (answer.status !== 200) throw new Error('状态码 ' + answer.status + '：' + JSON.stringify(answer.body));
    if (!String(answer.body.text).includes('second line')) throw new Error('预览内容不对');
    return 'ok';
  });

  await step('files/list 路由', async () => {
    const answer = await callRoute(plugin.routes, '/api/dsh-ssh-terminal/files/list?host=e2e-' + encodeURIComponent(target.host) + '&path=' + encodeURIComponent(remoteDir));
    if (answer.status !== 200) throw new Error('状态码 ' + answer.status + '：' + JSON.stringify(answer.body));
    if (!Array.isArray(answer.body.entries) || answer.body.entries.length < 2) throw new Error('条目数不对：' + JSON.stringify(answer.body.entries));
    return answer.body.entries.length + ' 项';
  });

  await step('files/upload 路由（原始 body 上传）', async () => {
    const entry = plugin.routes.get('/api/dsh-ssh-terminal/files/upload');
    const req = fakeRequest({
      method: 'POST',
      url: '/api/dsh-ssh-terminal/files/upload?host=e2e-' + encodeURIComponent(target.host) + '&path=' + encodeURIComponent(remoteDir + '/via-route.txt'),
      body: 'uploaded through the HTTP route\n',
    });
    const res = fakeResponse();
    await entry.handler(req, res);
    const body = JSON.parse(res.written);
    if (res.status !== 200 || body.ok !== true) throw new Error(JSON.stringify(body));
    return body.size + ' 字节';
  });

  await step('files/raw 路由（下载流）', async () => {
    const entry = plugin.routes.get('/api/dsh-ssh-terminal/files/raw');
    const req = fakeRequest({ url: '/api/dsh-ssh-terminal/files/raw?host=e2e-' + encodeURIComponent(target.host) + '&path=' + encodeURIComponent(remoteDir + '/via-route.txt') + '&download=1' });
    const res = fakeResponse();
    const pending = new Promise((resolve) => {
      res.on('close', resolve);
      res.on('finish', resolve);
    });
    const handled = Promise.resolve(entry.handler(req, res));
    await handled;
    await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (res.status !== 200) throw new Error('状态码 ' + res.status);
    if (!res.written.includes('uploaded through')) throw new Error('下载内容不对：' + res.written.slice(0, 200));
    return 'content-type ' + res.headers['content-type'];
  });

  await step('ssh_terminal_close（关闭会话）', async () => {
    const value = await runTool(plugin.tools, 'ssh_terminal_close', { sessionId });
    if (value.ok !== true) throw new Error('关闭失败');
    const list = await runTool(plugin.tools, 'ssh_terminal_list', {});
    if (list.sessions.length !== 0) throw new Error('关闭后仍有会话：' + list.sessions.length);
    return '会话已释放';
  });

  await step('未确认的删除被拒绝（远端文件仍在）', async () => {
    let rejected = false;
    try {
      await runTool(plugin.tools, 'ssh_file_op', { host: 'e2e-' + target.host, op: 'remove', path: remoteDir + '/renamed.txt' });
    } catch {
      rejected = true;
    }
    if (rejected !== true) throw new Error('没有拒绝未确认删除');
    const listing = await runTool(plugin.tools, 'ssh_list_dir', { host: 'e2e-' + target.host, path: remoteDir });
    if (typeof listing.error === 'string' && listing.error !== '') throw new Error('列目录失败：' + listing.error);
    if (!listing.entries.some((entry) => entry.name === 'renamed.txt')) throw new Error('文件被误删：' + listing.entries.map((entry) => entry.name).join(','));
    return '已拒绝且文件仍在';
  });

  await step('ssh_file_op remove（递归清理远端目录）', async () => {
    const value = await runTool(plugin.tools, 'ssh_file_op', {
      host: 'e2e-' + target.host,
      op: 'remove',
      path: remoteDir,
      recursive: true,
      confirm: true,
    });
    if (value.ok !== true) throw new Error('删除失败');
    return '已清理 ' + remoteDir;
  });
} finally {
  if (sessionId !== '') {
    try {
      await runTool(plugin.tools, 'ssh_terminal_close', { sessionId });
    } catch {
      // Already closed.
    }
  }
  await plugin.dispose();
  await rm(root, { recursive: true, force: true });
  summarize();
}
// @AI-End cV4pL 20261104 DSH
