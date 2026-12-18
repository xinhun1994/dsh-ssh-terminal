// @AI-Begin dB4kV 20261104 DSH
/**
 * Host-half self test for `dsh-ssh-terminal`.
 *
 * The suite drives the real `index.js` + `lib/store.js` + `lib/http.js` code with
 * a mocked Host context (tool registry, route registry, in-memory credentials)
 * and a temporary host file. No real SSH connection is opened here: everything
 * that touches a remote host lives in `test/session.test.mjs`,
 * `test/sftp.test.mjs` and the manual smoke scripts.
 *
 * Run with: node test/host.test.mjs
 */

import { mkdirSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';
import { RequestError, isTrustedRequest, messageOf } from '../lib/http.js';
import { createHostStore, credentialRef } from '../lib/store.js';
// @AI-End dB4kV 20261104 DSH

// @AI-Begin qC7nM 20261104 DSH
/** Collected failures, reported at the end. */
const failures = [];

/** Number of passing tests. */
let passed = 0;

/**
 * Assert one condition.
 * @param condition - value that must be truthy.
 * @param message - failure message.
 */
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Assert strict equality.
 * @param actual - produced value.
 * @param expected - expected value.
 * @param message - failure message.
 */
function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(message + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
  }
}

/**
 * Assert that one async call throws, and that the message matches a pattern.
 * @param task - async function expected to throw.
 * @param pattern - regular expression the message must match.
 * @param message - failure message prefix.
 * @returns the thrown message.
 */
async function assertThrows(task, pattern, message) {
  let thrown;
  try {
    await task();
  } catch (error) {
    thrown = error;
  }
  if (thrown === undefined) throw new Error(message + '：没有抛错');
  const text = messageOf(thrown);
  if (!pattern.test(text)) throw new Error(message + '：错误消息不匹配「' + text + '」');
  return text;
}

/**
 * Run one test and record its outcome.
 * @param name - test name.
 * @param task - async test body.
 */
async function test(name, task) {
  try {
    await task();
    passed += 1;
    console.log('PASS ' + name);
  } catch (error) {
    failures.push({ name, message: messageOf(error) });
    console.log('FAIL ' + name + ' — ' + messageOf(error));
  }
}
// @AI-End qC7nM 20261104 DSH

// @AI-Begin fR2sX 20261104 DSH
/**
 * In-memory stand-in for the Host `credentials` service.
 * @returns the service, exposing its backing map as `secrets`.
 */
function createMockCredentials() {
  const secrets = new Map();
  return {
    secrets,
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
}

/**
 * Build one mock Host context that records every registration.
 * @param credentials - mock credential service.
 * @returns `{ ctx, tools, routes, effects }`.
 */
function createMockContext(credentials) {
  const tools = new Map();
  const routes = new Map();
  const effects = [];
  const services = new Map([['credentials', credentials]]);
  const ctx = {
    logger: null,
    get(name) {
      return services.get(name);
    },
    tools: {
      register(definition) {
        assert(typeof definition?.name === 'string' && definition.name !== '', '工具缺少 name');
        assert(!tools.has(definition.name), '工具重复注册：' + definition.name);
        tools.set(definition.name, definition);
      },
    },
    webServer: {
      register(entry) {
        assert(typeof entry?.path === 'string' && entry.path !== '', '路由缺少 path');
        assert(!routes.has(entry.path), '路由重复注册：' + entry.path);
        routes.set(entry.path, entry);
        return () => {
          routes.delete(entry.path);
        };
      },
    },
    effect(setup, label) {
      effects.push({ label, dispose: setup() });
    },
  };
  return { ctx, tools, routes, effects };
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
    const body = Buffer.from(typeof options.body === 'string' ? options.body : JSON.stringify(options.body), 'utf8');
    chunks.push(body);
  }
  return {
    url: options.url ?? '/',
    method: options.method ?? 'GET',
    headers: { host: '127.0.0.1:1234', ...(options.headers ?? {}) },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
    on(event, listener) {
      listeners.set(event, listener);
      return this;
    },
    destroy() {
      listeners.delete('data');
    },
    pipe() {
      return this;
    },
    start() {
      const dataListener = listeners.get('data');
      const endListener = listeners.get('end');
      for (const chunk of chunks) {
        if (dataListener !== undefined) dataListener(chunk);
      }
      if (endListener !== undefined) endListener();
      return this;
    },
  };
}

/**
 * Build one minimal Node response that records status, headers and body.
 * @param options - `{ onWrite }` hook receiving every written chunk.
 * @returns the fake response.
 */
function fakeResponse(options = {}) {
  const response = {
    status: 0,
    headers: {},
    chunks: [],
    writableEnded: false,
    written: '',
    writeHead(status, headers) {
      response.status = status;
      response.headers = { ...headers };
      return response;
    },
    write(chunk) {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      response.chunks.push(text);
      response.written += text;
      if (typeof options.onWrite === 'function') options.onWrite(text);
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) response.write(chunk);
      response.writableEnded = true;
    },
    on() {
      return response;
    },
    once(event, listener) {
      if (event === 'finish' || event === 'close') response.onFinish = listener;
      return response;
    },
    emit(event) {
      if (event === 'close' && typeof response.onFinish === 'function') response.onFinish();
      return true;
    },
    flushHeaders() {},
    destroy() {
      response.writableEnded = true;
    },
  };
  return response;
}

/**
 * Call one registered route and read its JSON answer.
 * @param routes - route registry from the mock context.
 * @param path - route path.
 * @param options - request options passed to `fakeRequest`.
 * @returns `{ status, body }`.
 */
async function callRoute(routes, target, options = {}) {
  const path = String(target).split('?')[0];
  const entry = routes.get(path);
  assert(entry !== undefined, '路由未注册：' + path);
  const req = fakeRequest({ ...options, url: String(target) });
  const res = fakeResponse(options.response);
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
// @AI-End fR2sX 20261104 DSH

// @AI-Begin wK9tH 20261104 DSH
/**
 * Create one temporary workspace folder for the suite.
 * @returns the absolute folder path.
 */
async function makeTempDir() {
  return mkdtemp(join(tmpdir(), 'dsh-ssh-terminal-host-'));
}

/**
 * Build the plugin state used by most tests.
 * @param root - temporary folder.
 * @param credentials - mock credential service.
 * @returns the mounted plugin.
 */
let mountSeq = 0;

function mount(root, credentials, tag = '') {
  mountSeq += 1;
  const folder = join(root, tag === '' ? 'case-' + mountSeq : tag + '-' + mountSeq);
  mkdirSync(folder, { recursive: true });
  const hostsFile = join(folder, 'hosts.json');
  const mounted = createMockContext(credentials);
  apply({ ...mounted.ctx, logger: null }, { hostsFile, maxSessions: 4, bufferBytes: 65536 });
  return { ...mounted, hostsFile };
}
// @AI-End wK9tH 20261104 DSH

// @AI-Begin hM3pQ 20261104 DSH
const root = await makeTempDir();
// 固化 DSH_HOME：让 store 的旧版导入只看临时目录，不会读到本机真实清单。
process.env.DSH_HOME = root;

try {
  await test('apply 注册 14 个 ssh_* 工具', async () => {
    const { tools, effects } = mount(root, createMockCredentials());
    const names = [...tools.keys()].sort();
    assertEqual(names.length, 14, '工具数量');
    for (const expected of [
      'ssh_list_hosts',
      'ssh_test_connection',
      'ssh_exec',
      'ssh_terminal_open',
      'ssh_terminal_send',
      'ssh_terminal_read',
      'ssh_terminal_close',
      'ssh_terminal_list',
      'ssh_list_dir',
      'ssh_read_file',
      'ssh_write_file',
      'ssh_upload',
      'ssh_download',
      'ssh_file_op',
    ]) {
      assert(tools.has(expected), '缺少工具 ' + expected);
    }
    assert(effects.length > 0, '没有注册任何 effect');
  });

  await test('apply 注册 22 条路由（19 条 API + 3 个终端资源）', async () => {
    const { routes } = mount(root, createMockCredentials());
    assertEqual(routes.size, 22, '路由数量');
    for (const suffix of [
      '/health', '/hosts', '/hosts/save', '/hosts/delete', '/hosts/test',
      '/terminal/open', '/terminal/input', '/terminal/resize', '/terminal/close',
      '/terminal/sessions', '/terminal/stream',
      '/files/list', '/files/read', '/files/write', '/files/raw', '/files/upload',
      '/files/mkdir', '/files/remove', '/files/rename',
      '/asset/xterm.js', '/asset/xterm.css', '/asset/addon-fit.js',
    ]) {
      assert(routes.has('/api/dsh-ssh-terminal' + suffix), '缺少路由 ' + suffix);
    }
  });

  await test('保存主机：密码进凭据、清单不含密码', async () => {
    const credentials = createMockCredentials();
    const { routes, hostsFile } = mount(root, credentials);
    const saved = await callRoute(routes, '/api/dsh-ssh-terminal/hosts/save', {
      method: 'POST',
      body: { name: 'demo', host: '10.0.0.9', port: 2222, user: 'root', auth: 'password', password: 'S3cret!', tags: 'prod, db' },
    });
    assertEqual(saved.status, 200, 'save 状态码');
    assertEqual(saved.body.ok, true, 'save ok');
    assertEqual(saved.body.host.name, 'demo', 'name');
    assertEqual(saved.body.host.port, 2222, 'port');
    assertEqual(saved.body.host.passwordConfigured, true, 'passwordConfigured');
    assertEqual(JSON.stringify(saved.body).includes('S3cret!'), false, '响应里出现了明文密码');
    const stored = await readFile(hostsFile, 'utf8');
    assertEqual(stored.includes('S3cret!'), false, '清单文件里出现了明文密码');
    assertEqual([...credentials.secrets.keys()].length, 1, '凭据条数');
    const listed = await callRoute(routes, '/api/dsh-ssh-terminal/hosts');
    assertEqual(listed.body.hosts.length, 1, '列出主机条数');
    assertEqual(listed.body.hosts[0].passwordConfigured, true, '列表里的密码状态');
  });

  await test('保存主机：名称为空/重复被拒绝', async () => {
    const { routes } = mount(root, createMockCredentials());
    const empty = await callRoute(routes, '/api/dsh-ssh-terminal/hosts/save', {
      method: 'POST',
      body: { name: '', host: '10.0.0.1', user: 'root' },
    });
    assertEqual(empty.status, 400, '空名称状态码');

    await callRoute(routes, '/api/dsh-ssh-terminal/hosts/save', {
      method: 'POST',
      body: { name: 'dup', host: '10.0.0.2', user: 'root', password: 'x' },
    });
    const duplicate = await callRoute(routes, '/api/dsh-ssh-terminal/hosts/save', {
      method: 'POST',
      body: { name: 'DUP', host: '10.0.0.3', user: 'root' },
    });
    assertEqual(duplicate.status, 400, '重复名称状态码');
    assert(/已被占用/.test(duplicate.body.error), '重复名称错误信息：' + duplicate.body.error);
  });

  await test('返回给前端的主机记录不带任何密钥字段', async () => {
    const credentials = createMockCredentials();
    const { routes } = mount(root, credentials);
    await callRoute(routes, '/api/dsh-ssh-terminal/hosts/save', {
      method: 'POST',
      body: { name: 'keyscan', host: '10.0.0.5', user: 'root', password: 'p', passphrase: 'pp' },
    });
    const listed = await callRoute(routes, '/api/dsh-ssh-terminal/hosts');
    const text = JSON.stringify(listed.body);
    assertEqual(text.includes('"p"'), false, '响应里出现了密码');
    assertEqual(text.includes('pp'), false, '响应里出现了口令');
  });

  await test('删除主机同时清理凭据', async () => {
    const credentials = createMockCredentials();
    const { routes } = mount(root, credentials);
    const saved = await callRoute(routes, '/api/dsh-ssh-terminal/hosts/save', {
      method: 'POST',
      body: { name: 'temp', host: '10.0.0.7', user: 'root', password: 'bye' },
    });
    const id = saved.body.host.id;
    assert(credentials.secrets.has(credentialRef(id, 'PASSWORD')), '密码没有写进凭据');
    const removed = await callRoute(routes, '/api/dsh-ssh-terminal/hosts/delete', { method: 'POST', body: { id } });
    assertEqual(removed.status, 200, '删除状态码');
    assertEqual(credentials.secrets.size, 0, '凭据未清理');
    const listed = await callRoute(routes, '/api/dsh-ssh-terminal/hosts');
    assertEqual(listed.body.hosts.length, 0, '删除后仍有主机');
  });

  await test('health 路由报告主机/会话/存储路径', async () => {
    const { routes, hostsFile } = mount(root, createMockCredentials());
    const health = await callRoute(routes, '/api/dsh-ssh-terminal/health');
    assertEqual(health.status, 200, 'health 状态码');
    assertEqual(health.body.ok, true, 'health ok');
    assertEqual(health.body.plugin, 'ssh-terminal', 'plugin 名称');
    assertEqual(health.body.store, hostsFile, 'store 路径');
    assertEqual(health.body.sessions, 0, '初始会话数');
  });

  await test('非回环请求被拒绝（403）', async () => {
    const { routes } = mount(root, createMockCredentials());
    const denied = await callRoute(routes, '/api/dsh-ssh-terminal/health', { remoteAddress: '10.1.2.3' });
    assertEqual(denied.status, 403, '非回环状态码');
    const crossSite = await callRoute(routes, '/api/dsh-ssh-terminal/health', { headers: { 'sec-fetch-site': 'cross-site' } });
    assertEqual(crossSite.status, 403, '跨站状态码');
    assertEqual(isTrustedRequest(fakeRequest({ remoteAddress: '192.168.1.1' })), false, 'isTrustedRequest 非回环');
  });

  await test('方法不匹配返回 405', async () => {
    const { routes } = mount(root, createMockCredentials());
    const wrong = await callRoute(routes, '/api/dsh-ssh-terminal/hosts', { method: 'POST' });
    assertEqual(wrong.status, 405, '方法不匹配状态码');
  });

  await test('请求体非法 JSON 返回 400', async () => {
    const { routes } = mount(root, createMockCredentials());
    const bad = await callRoute(routes, '/api/dsh-ssh-terminal/hosts/save', { method: 'POST', body: '{not json' });
    assertEqual(bad.status, 400, '非法 JSON 状态码');
  });

  await test('未知主机返回 404，未知会话返回 404', async () => {
    const { routes } = mount(root, createMockCredentials());
    const missingHost = await callRoute(routes, '/api/dsh-ssh-terminal/files/list?host=nope&path=/tmp');
    assertEqual(missingHost.status, 404, '未知主机状态码');
    const missingSession = await callRoute(routes, '/api/dsh-ssh-terminal/terminal/input', {
      method: 'POST',
      body: { session: 's12345678', data: 'x' },
    });
    assertEqual(missingSession.status, 404, '未知会话状态码');
  });

  await test('终端资源路由实际返回 xterm 资源', async () => {
    const { routes } = mount(root, createMockCredentials());
    const asset = await callRoute(routes, '/api/dsh-ssh-terminal/asset/xterm.css', { response: {} });
    assertEqual(asset.status, 200, 'xterm.css 状态码');
    assert(String(asset.response.headers['content-type']).includes('text/css'), 'xterm.css content-type');
    const js = await callRoute(routes, '/api/dsh-ssh-terminal/asset/xterm.js', { response: {} });
    assertEqual(js.status, 200, 'xterm.js 状态码');
    assert(String(js.response.headers['content-type']).includes('javascript'), 'xterm.js content-type');
  });

  await test('写文件/删除必须 confirm=true', async () => {
    const { tools } = mount(root, createMockCredentials());
    await assertThrows(
      () => tools.get('ssh_write_file').execute({ host: 'x', path: '/tmp/a', text: 'hi' }),
      /confirm/,
      'ssh_write_file 未确认',
    );
    await assertThrows(
      () => tools.get('ssh_file_op').execute({ host: 'x', op: 'remove', path: '/tmp/a' }),
      /confirm/,
      'ssh_file_op remove 未确认',
    );
    await assertThrows(
      () => tools.get('ssh_file_op').execute({ host: 'x', op: 'chmod', path: '/tmp/a' }),
      /不支持的 op/,
      'ssh_file_op 未知 op',
    );
  });

  await test('ssh_list_hosts 工具走真实 store', async () => {
    const credentials = createMockCredentials();
    const { tools } = mount(root, credentials);
    const before = await tools.get('ssh_list_hosts').execute({});
    assertEqual(Array.isArray(before.hosts), true, 'hosts 数组');
    const rendered = tools.get('ssh_list_hosts').output.render({}, before);
    assert(Array.isArray(rendered) && rendered[0].type === 'text', 'render 返回文本');
  });

  await test('ssh_terminal_list 空列表可渲染', async () => {
    const { tools } = mount(root, createMockCredentials());
    const value = await tools.get('ssh_terminal_list').execute({});
    assertEqual(value.sessions.length, 0, '初始会话数');
    const rendered = tools.get('ssh_terminal_list').output.render({}, value);
    assert(/没有打开/.test(rendered[0].text), '空列表文案：' + rendered[0].text);
  });

  await test('resolve() 在缺密码时给出可操作提示', async () => {
    const store = createHostStore({ file: join(root, 'resolve-hosts.json'), credentials: createMockCredentials(), logger: null });
    const host = await store.save({ name: 'nopass', host: '10.0.0.11', user: 'root' });
    await assertThrows(() => store.resolve(host.id), /还没有配置密码/, '缺密码');
    await store.save({ id: host.id, name: 'nopass', host: '10.0.0.11', user: 'root', password: 'y' });
    const resolved = await store.resolve('nopass');
    assertEqual(resolved.password, 'y', '解析出的密码');
    assertEqual(resolved.username, 'root', '用户名');
    assertEqual(resolved.port, 22, '默认端口');
  });

  await test('旧版 dsh-ssh.json 一次性导入（含密码迁移）', async () => {
    const folder = join(root, 'legacy');
    await mkdir(folder, { recursive: true });
    const legacyFile = join(folder, 'dsh-ssh.json');
    await writeFile(legacyFile, JSON.stringify({
      version: 1,
      hosts: [{ alias: 'old15', host: '172.80.13.15', port: 22, user: 'root', auth: { kind: 'password', password: 'legacy-pw' } }],
    }), 'utf8');
    const credentials = createMockCredentials();
    const store = createHostStore({
      file: join(folder, 'dsh-ssh-terminal', 'hosts.json'),
      legacyFile,
      credentials,
      logger: null,
    });
    const hosts = await store.list();
    assertEqual(hosts.length, 1, '导入主机数');
    assertEqual(hosts[0].name, 'old15', '导入名称');
    assertEqual(hosts[0].passwordConfigured, true, '导入密码状态');
    const resolved = await store.resolve('old15');
    assertEqual(resolved.password, 'legacy-pw', '导入密码未迁移');
    assertEqual([...credentials.secrets.values()].includes('legacy-pw'), true, '密码没有进凭据服务');
    const untouched = JSON.parse(await readFile(legacyFile, 'utf8'));
    assertEqual(untouched.hosts.length, 1, '旧文件被改动了');
  });

  await test('损坏的清单文件被备份并重建', async () => {
    const folder = join(root, 'corrupt');
    await mkdir(folder, { recursive: true });
    const file = join(folder, 'hosts.json');
    await writeFile(file, '{ this is not json', 'utf8');
    const store = createHostStore({ file, credentials: createMockCredentials(), logger: null });
    const hosts = await store.list();
    assertEqual(hosts.length, 0, '损坏文件后应为空清单');
    assert(store.warnings.some((text) => /损坏/.test(text)), '没有记录损坏告警');
    const saved = await store.save({ name: 'after', host: '10.0.0.12', user: 'root', password: 'p' });
    assertEqual(saved.name, 'after', '重建后可以继续写入');
  });

  await test('RequestError 携带状态码', async () => {
    const error = new RequestError('测试错误', 418);
    assertEqual(error.status, 418, 'RequestError 状态码');
    assertEqual(messageOf(error), '测试错误', 'RequestError 消息');
  });

  // @AI-Begin Jp8d1 20261217 Claude Code
  await test('isTrustedRequest：trustedAddresses 白名单语义', async () => {
    // a) 回环来源 + 回环 Host 仍通过
    assertEqual(isTrustedRequest(fakeRequest()), true, '回环来源 + 回环 Host');
    // b) Tailscale 来源 + 对应 Host，命中 CIDR 放行；空白名单拒绝
    const tailscale = fakeRequest({
      remoteAddress: '100.73.254.60',
      headers: { host: '100.73.254.60:3080' },
    });
    assertEqual(isTrustedRequest(tailscale, ['100.64.0.0/10']), true, 'CIDR 命中放行');
    assertEqual(isTrustedRequest(tailscale, []), false, '空白名单拒绝');
    // c) 回环来源 + 非回环 Host，即使白名单命中 CIDR 也拒绝
    assertEqual(isTrustedRequest(fakeRequest({
      remoteAddress: '127.0.0.1',
      headers: { host: '100.73.254.60:3080' },
    }), ['100.64.0.0/10']), false, '回环来源不可搭配非回环 Host');
    // d) 命中白名单但 cross-site 仍拒绝
    assertEqual(isTrustedRequest(fakeRequest({
      remoteAddress: '100.73.254.60',
      headers: { host: '100.73.254.60:3080', 'sec-fetch-site': 'cross-site' },
    }), ['100.64.0.0/10']), false, 'cross-site 拒绝');
    // e) 非法 / 空 / 非字符串规则一律忽略
    assertEqual(isTrustedRequest(tailscale, ['', 'not-an-ip', '100.64.0.0/99', 123, null]), false, '非法规则忽略');
    // f) IPv4-mapped IPv6 来源按归一化后的 IPv4 命中 CIDR
    assertEqual(isTrustedRequest(fakeRequest({
      remoteAddress: '::ffff:100.73.254.60',
      headers: { host: '100.73.254.60:3080' },
    }), ['100.64.0.0/10']), true, '::ffff 映射地址命中 CIDR');
  });

  await test('trustedAddresses 路由放行白名单来源，非白名单仍 403', async () => {
    const folder = join(root, 'trusted-routes');
    mkdirSync(folder, { recursive: true });
    const mounted = createMockContext(createMockCredentials());
    apply({ ...mounted.ctx, logger: null }, {
      hostsFile: join(folder, 'hosts.json'),
      trustedAddresses: ['100.64.0.0/10'],
    });
    const allowed = await callRoute(mounted.routes, '/api/dsh-ssh-terminal/hosts', {
      remoteAddress: '100.73.254.60',
      headers: { host: '100.73.254.60:3080' },
    });
    assertEqual(allowed.status, 200, '白名单来源状态码');
    assertEqual(allowed.body.ok, true, '白名单来源业务响应');

    const { routes: deniedRoutes } = mount(root, createMockCredentials());
    const denied = await callRoute(deniedRoutes, '/api/dsh-ssh-terminal/hosts', {
      remoteAddress: '100.73.254.60',
      headers: { host: '100.73.254.60:3080' },
    });
    assertEqual(denied.status, 403, '未配置白名单状态码');
  });
  // @AI-End Jp8d1 20261217 Claude Code
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log('\n通过 ' + passed + ' 项，失败 ' + failures.length + ' 项');
if (failures.length > 0) {
  for (const failure of failures) console.log('- ' + failure.name + '：' + failure.message);
  process.exitCode = 1;
}
// @AI-End hM3pQ 20261104 DSH
