// @AI-Begin r7Yk2 20261104 DSH
/**
 * Self test for the ssh-terminal Host core.
 *
 * `lib/session.js` is driven with a fake SSH manager (fake connection + fake
 * shell channel), and `lib/ssh.js` with an injected fake `Client`, so no real
 * SSH host or network is touched. Both suites live here because the task owns
 * exactly one test file.
 *
 * Run with: node test/session.test.mjs
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { after, describe, test } from 'node:test';
import { createSessionManager } from '../lib/session.js';
import { createSshManager } from '../lib/ssh.js';
// @AI-End r7Yk2 20261104 DSH

// @AI-Begin s3Nw8 20261104 DSH
/** Number of test cases that finished without throwing. */
let passed = 0;

/**
 * Register one test case and count it.
 * @param name - case name.
 * @param fn - test body.
 * @returns void
 */
function it(name, fn) {
  test(name, async () => {
    await fn();
    passed += 1;
  });
}

/**
 * Sleep for a while inside a test.
 * @param ms - milliseconds.
 * @returns a promise resolved after the delay.
 */
function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/**
 * Assert that a synchronous call throws an error with one code.
 * @param name - case name used in the failure message.
 * @param fn - call to run.
 * @param code - expected `error.code`.
 * @returns void
 */
function expectThrowCode(name, fn, code) {
  try {
    fn();
  } catch (error) {
    assert.equal(error.code, code, name + ' 的错误码不符：' + String(error.code));
    return;
  }
  assert.fail(name + ' 没有抛错');
}
// @AI-End s3Nw8 20261104 DSH

// @AI-Begin t5Qb6 20261104 DSH
/**
 * Fake PTY channel: records writes, exposes a window and can emit shell events.
 */
class FakeStream extends EventEmitter {
  constructor() {
    super();
    this.written = [];
    this.window = null;
    this.ended = false;
    this.closed = false;
    this.pid = 4242;
    this.stderr = new EventEmitter();
  }

  write(data, callback) {
    this.written.push(String(data));
    if (typeof callback === 'function') setImmediate(() => callback(null));
    return true;
  }

  end() {
    this.ended = true;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', null, '');
  }

  setWindow(rows, cols, height, width) {
    this.window = { rows, cols, height, width };
  }

  /** Emit one text chunk as the remote shell would. */
  push(text) {
    this.emit('data', Buffer.from(text, 'utf8'));
  }

  /** Emit raw bytes (used to cut a multi-byte character in half). */
  pushBytes(bytes) {
    this.emit('data', Buffer.from(bytes));
  }

  /** Emit exit + close, as a finished remote shell would. */
  finish(code) {
    this.emit('exit', code);
    this.emit('close', code);
  }
}

/**
 * Fake ssh2 client: only the surface `lib/session.js` needs.
 */
class FakeConnection extends EventEmitter {
  constructor() {
    super();
    this.shells = [];
  }

  shell(settings, callback) {
    const stream = new FakeStream();
    this.shells.push({ settings, stream });
    setImmediate(() => callback(null, stream));
  }
}

/**
 * Fake `SshManager`: hands out leases over FakeConnection instances.
 * @returns the fake manager.
 */
function createFakeSsh() {
  const leases = [];
  return {
    leases,
    async acquire(hostId) {
      const connection = new FakeConnection();
      const lease = {
        hostId,
        connection,
        released: 0,
        release() {
          this.released += 1;
        },
        async sftp() {
          return { end() {} };
        },
      };
      leases.push(lease);
      return lease;
    },
  };
}

/**
 * Build a session manager over a fake SSH manager.
 * @param options - extra session manager options.
 * @returns `{ ssh, manager }`.
 */
function makeSessionManager(options = {}) {
  const ssh = createFakeSsh();
  const manager = createSessionManager({ ssh, logger: null, idleMs: 0, ...options });
  return { ssh, manager };
}
// @AI-End t5Qb6 20261104 DSH

// @AI-Begin u2Zc9 20261104 DSH
/**
 * Fake `ssh2.Client`: the surface `lib/ssh.js` uses, with scriptable behaviour.
 */
class FakeSshClient extends EventEmitter {
  constructor(behavior = {}) {
    super();
    this.behavior = behavior;
    this.config = null;
    this.ended = false;
    this.execCalls = [];
    this.sftpCalls = 0;
    this._remoteVer = behavior.remoteVer;
  }

  connect(config) {
    this.config = config;
    setImmediate(() => {
      if (this.behavior.connectError !== undefined) this.emit('error', this.behavior.connectError);
      else this.emit('ready');
    });
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    setImmediate(() => this.emit('close'));
  }

  destroy() {
    this.ended = true;
  }

  exec(command, callback) {
    this.execCalls.push(command);
    setImmediate(() => {
      if (this.behavior.execError !== undefined) {
        callback(this.behavior.execError);
        return;
      }
      const stream = typeof this.behavior.execStream === 'function' ? this.behavior.execStream(command) : createExecStream();
      callback(null, stream);
    });
  }

  sftp(callback) {
    this.sftpCalls += 1;
    setImmediate(() => callback(null, { end() {} }));
  }
}

/**
 * Build one fake exec channel.
 * @param options - `{ stdout, stderr, code, neverClose, closeDelay }`.
 * @returns the fake channel.
 */
function createExecStream(options = {}) {
  const stream = new FakeStream();
  const stdout = options.stdout ?? '';
  const stderr = options.stderr ?? '';
  const code = options.code ?? 0;
  setImmediate(() => {
    if (stdout !== '') stream.emit('data', Buffer.from(stdout, 'utf8'));
    if (stderr !== '') stream.stderr.emit('data', Buffer.from(stderr, 'utf8'));
    if (options.neverClose === true) return;
    const delay = options.closeDelay ?? 0;
    const timer = setTimeout(() => stream.emit('close', code, ''), delay);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return stream;
}

/**
 * Build an SSH manager over an injected fake client factory.
 * @param behavior - fake client behaviour passed to FakeSshClient.
 * @param options - extra manager options (`resolveHost` override included).
 * @returns `{ manager, clients }`.
 */
function makeSshManager(behavior = {}, options = {}) {
  const clients = [];
  const manager = createSshManager({
    resolveHost: async () => ({ host: '1.2.3.4', port: 22, username: 'root', password: 'secret' }),
    logger: null,
    connect: () => {
      const client = new FakeSshClient(behavior);
      clients.push(client);
      return client;
    },
    ...options,
  });
  return { manager, clients };
}
// @AI-End u2Zc9 20261104 DSH

// @AI-Begin v8Hm4 20261104 DSH
describe('lib/session.js', () => {
  it('open() 返回已连接快照并自持 lease', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1', name: 'demo', cols: 100, rows: 40 });
    assert.equal(snap.status, 'connected');
    assert.equal(snap.hostId, 'h1');
    assert.equal(snap.name, 'demo');
    assert.equal(snap.cols, 100);
    assert.equal(snap.rows, 40);
    assert.equal(snap.cursor, 0);
    assert.equal(snap.pid, 4242);
    assert.equal(snap.exitCode, null);
    assert.equal(manager.has(snap.id), true);
    assert.equal(manager.list().length, 1);
    assert.equal(ssh.leases.length, 1);
    assert.equal(ssh.leases[0].released, 0, '会话期间不应释放连接');
    assert.match(snap.id, /^s[0-9a-f]{8}$/);
    assert.equal(ssh.leases[0].connection.shells[0].settings.term, 'xterm-256color');
    await manager.dispose();
    assert.equal(ssh.leases[0].released, 1);
  });

  it('read() 按 cursor 增量返回并保持单调', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    stream.push('hello');
    let result = manager.read(snap.id);
    assert.equal(result.data, 'hello');
    assert.equal(result.cursor, 5);
    assert.equal(result.dropped, false);
    assert.equal(result.status, 'connected');
    assert.equal(result.exited, false);
    stream.push(' world');
    result = manager.read(snap.id, { since: 5 });
    assert.equal(result.data, ' world');
    assert.equal(result.cursor, 11);
    result = manager.read(snap.id, { since: 11 });
    assert.equal(result.data, '');
    assert.equal(result.cursor, 11);
    assert.equal(result.dropped, false);
    await manager.dispose();
  });

  it('read({maxBytes}) 分页读取且不重复', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    ssh.leases[0].connection.shells[0].stream.push('abcdef');
    let result = manager.read(snap.id, { since: 0, maxBytes: 2 });
    assert.deepEqual([result.data, result.cursor], ['ab', 2]);
    result = manager.read(snap.id, { since: result.cursor, maxBytes: 2 });
    assert.deepEqual([result.data, result.cursor], ['cd', 4]);
    result = manager.read(snap.id, { since: result.cursor, maxBytes: 10 });
    assert.deepEqual([result.data, result.cursor], ['ef', 6]);
    await manager.dispose();
  });

  it('环形缓冲按字节裁剪，旧 cursor 置 dropped', async () => {
    const { ssh, manager } = makeSessionManager({ bufferBytes: 16 });
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    stream.push('0123456789');
    stream.push('abcdefghij');
    assert.equal(manager.read(snap.id).cursor, 20);
    const full = manager.read(snap.id, { since: 0 });
    assert.equal(full.dropped, false);
    assert.equal(full.data, '456789abcdefghij');
    assert.equal(full.data.length, 16);
    const stale = manager.read(snap.id, { since: 2 });
    assert.equal(stale.dropped, true);
    assert.equal(stale.data, '456789abcdefghij');
    assert.equal(stale.cursor, 20);
    const kept = manager.read(snap.id, { since: 4 });
    assert.equal(kept.dropped, false);
    assert.equal(kept.data, '456789abcdefghij');
    const partial = manager.read(snap.id, { since: 5 });
    assert.equal(partial.data, '56789abcdefghij');
    await manager.dispose();
  });

  it('裁剪点不会切坏 UTF-8 多字节字符', async () => {
    const { ssh, manager } = makeSessionManager({ bufferBytes: 16 });
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    // 18 bytes trimmed to 16: the cut lands inside '中' and must skip to '文'.
    stream.push('中文测试中文');
    const result = manager.read(snap.id, { since: 0 });
    assert.equal(result.data.includes('\uFFFD'), false, '不应出现替换字符：' + result.data);
    assert.equal(result.data, '文测试中文');
    assert.equal(result.cursor, 18);
    assert.equal(Buffer.byteLength(result.data, 'utf8'), 15);
    await manager.dispose();
  });

  it('订阅者收到连续可解码的输出（拆分的字节被拼回）', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    const events = [];
    const unsubscribe = manager.subscribe(snap.id, (event) => events.push(event));
    stream.push('abc');
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { type: 'data', data: 'abc', cursor: 3 });
    // First two bytes of '你' produce no text yet.
    stream.pushBytes([0xe4, 0xbd]);
    assert.equal(events.length, 1);
    // The third byte completes the character.
    stream.pushBytes([0xa0]);
    assert.equal(events.length, 2);
    assert.equal(events[1].data, '你');
    assert.equal(events[1].cursor, 6);
    unsubscribe();
    stream.push('de');
    assert.equal(events.length, 2, '退订后不应再收到事件');
    await manager.dispose();
  });

  it('远端 shell 退出后保留缓冲并拒绝写入', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    const events = [];
    manager.subscribe(snap.id, (event) => events.push(event));
    stream.push('bye\n');
    stream.finish(7);
    const exited = events.find((event) => event.type === 'exit');
    assert.equal(exited.exitCode, 7);
    const result = manager.read(snap.id, { since: 0 });
    assert.equal(result.status, 'exited');
    assert.equal(result.exited, true);
    assert.equal(result.exitCode, 7);
    assert.equal(result.data, 'bye\n');
    assert.equal(manager.has(snap.id), true);
    assert.equal(ssh.leases[0].released, 1, '退出后应释放连接');
    const writeResult = await manager.write(snap.id, 'x');
    assert.equal(writeResult.ok, false);
    assert.match(writeResult.error, /已退出/);
    assert.equal(manager.list()[0].status, 'exited');
    assert.equal((await manager.close(snap.id)).ok, true);
    assert.equal(manager.has(snap.id), false);
    await manager.dispose();
  });

  it('close() 幂等，释放连接并通知订阅者', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    const events = [];
    manager.subscribe(snap.id, (event) => events.push(event));
    assert.equal((await manager.close(snap.id, '用户断开')).ok, true);
    assert.equal(manager.has(snap.id), false);
    assert.equal(manager.list().length, 0);
    assert.equal(ssh.leases[0].released, 1);
    assert.equal(stream.ended, true, '应结束 channel');
    assert.equal(stream.written.includes('exit\r'), true, '应先发 exit');
    assert.equal(events.some((event) => event.type === 'close'), true);
    assert.equal((await manager.close(snap.id)).ok, false);
    expectThrowCode('关闭后再读', () => manager.read(snap.id), 'SESSION_NOT_FOUND');
    await manager.dispose();
  });

  it('连接断开时标记 closed 并保留会话', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    const events = [];
    manager.subscribe(snap.id, (event) => events.push(event));
    ssh.leases[0].connection.emit('error', new Error('socket hang up'));
    const result = manager.read(snap.id, { since: 0 });
    assert.equal(result.status, 'closed');
    assert.equal(result.exited, true);
    assert.equal(events.some((event) => event.type === 'close'), true);
    assert.equal(manager.has(snap.id), true);
    assert.equal(ssh.leases[0].released, 1);
    assert.equal((await manager.close(snap.id)).ok, true);
    await manager.dispose();
  });

  it('resize() 夹取范围并写入 PTY', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    const result = await manager.resize(snap.id, 5, 1000);
    assert.deepEqual(result, { ok: true, cols: 20, rows: 200 });
    assert.deepEqual(stream.window, { rows: 200, cols: 20, height: 0, width: 0 });
    assert.equal(manager.list()[0].cols, 20);
    assert.equal(manager.list()[0].rows, 200);
    stream.finish(0);
    assert.equal((await manager.resize(snap.id, 80, 24)).ok, false);
    await manager.dispose();
  });

  it('write() 统计字节数并拒绝已退出会话', async () => {
    const { ssh, manager } = makeSessionManager();
    const snap = await manager.open({ hostId: 'h1' });
    const stream = ssh.leases[0].connection.shells[0].stream;
    const result = await manager.write(snap.id, 'ls\r');
    assert.equal(result.ok, true);
    assert.equal(result.bytes, 3);
    assert.equal(stream.written.includes('ls\r'), true);
    const empty = await manager.write(snap.id, '');
    assert.deepEqual(empty, { ok: true, bytes: 0, error: '' });
    stream.finish(0);
    const rejected = await manager.write(snap.id, 'ls\r');
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /已退出/);
    await manager.dispose();
  });

  it('未知会话抛出 SESSION_NOT_FOUND', async () => {
    const { manager } = makeSessionManager();
    expectThrowCode('read', () => manager.read('snope'), 'SESSION_NOT_FOUND');
    await assert.rejects(manager.write('snope', 'x'), (error) => error.code === 'SESSION_NOT_FOUND');
    expectThrowCode('subscribe', () => manager.subscribe('snope', () => {}), 'SESSION_NOT_FOUND');
    assert.equal(manager.has('snope'), false);
    assert.equal((await manager.close('snope')).ok, false);
    await manager.dispose();
  });

  it('受 maxSessions 限制', async () => {
    const { manager } = makeSessionManager({ maxSessions: 1 });
    await manager.open({ hostId: 'h1' });
    await assert.rejects(manager.open({ hostId: 'h2' }), (error) => error.code === 'SESSION_LIMIT');
    await manager.dispose();
  });

  it('已退出会话在 idleMs 后被回收', async () => {
    const { ssh, manager } = makeSessionManager({ idleMs: 60 });
    const snap = await manager.open({ hostId: 'h1' });
    ssh.leases[0].connection.shells[0].stream.finish(0);
    assert.equal(manager.has(snap.id), true);
    await wait(200);
    assert.equal(manager.has(snap.id), false);
    assert.equal(manager.list().length, 0);
    await manager.dispose();
  });

  it('dispose() 关闭全部会话并释放连接', async () => {
    const { ssh, manager } = makeSessionManager();
    const first = await manager.open({ hostId: 'h1' });
    const second = await manager.open({ hostId: 'h2' });
    await manager.dispose();
    assert.equal(manager.has(first.id), false);
    assert.equal(manager.has(second.id), false);
    assert.equal(manager.list().length, 0);
    assert.equal(ssh.leases.length, 2);
    for (const lease of ssh.leases) assert.equal(lease.released, 1);
  });

  it('dispose() 后拒绝再打开会话', async () => {
    const { manager } = makeSessionManager();
    await manager.dispose();
    await assert.rejects(manager.open({ hostId: 'h1' }), (error) => error.code === 'SESSION_DISPOSED');
  });

  it('缺少 ssh 管理器时立即报错', () => {
    expectThrowCode('createSessionManager', () => createSessionManager({}), 'INVALID_OPTIONS');
  });
});
// @AI-End v8Hm4 20261104 DSH

// @AI-Begin w6Kj5 20261104 DSH
describe('lib/ssh.js', () => {
  it('同一主机并发 acquire 只建立一条连接', async () => {
    let connections = 0;
    const created = [];
    const { manager } = makeSshManager({}, {
      connect: () => {
        connections += 1;
        const client = new FakeSshClient();
        created.push(client);
        return client;
      },
    });
    const [first, second] = await Promise.all([manager.acquire('h1'), manager.acquire('h1')]);
    assert.equal(connections, 1);
    assert.equal(created.length, 1);
    assert.equal(manager.size(), 1);
    assert.equal(first.connection, created[0]);
    assert.equal(typeof first.sftp, 'function');
    assert.equal(first.hostId, 'h1');
    first.release();
    assert.equal(manager.size(), 1, '仍有引用时不应回收');
    second.release();
    assert.equal(manager.size(), 1, 'idleMs 内保留连接');
    await manager.dispose();
    assert.equal(manager.size(), 0);
    assert.equal(created[0].ended, true);
  });

  it('引用计数归零后按 idleMs 回收', async () => {
    const { manager, clients } = makeSshManager({}, { idleMs: 60 });
    const lease = await manager.acquire('h1');
    assert.equal(manager.size(), 1);
    lease.release();
    await wait(250);
    assert.equal(manager.size(), 0);
    assert.equal(clients[0].ended, true);
  });

  it('连接 close/error 时移出池并可重连', async () => {
    const { manager, clients } = makeSshManager();
    const lease = await manager.acquire('h1');
    clients[0].emit('error', new Error('keepalive timeout'));
    assert.equal(manager.size(), 0);
    lease.release();
    const again = await manager.acquire('h1');
    assert.equal(clients.length, 2);
    assert.equal(manager.size(), 1);
    again.release();
    await manager.dispose();
  });

  it('lease.sftp() 在租约内缓存', async () => {
    const { manager, clients } = makeSshManager();
    const lease = await manager.acquire('h1');
    const first = await lease.sftp(5000);
    const second = await lease.sftp(5000);
    assert.equal(first, second);
    assert.equal(clients[0].sftpCalls, 1);
    lease.release();
    await manager.dispose();
  });

  it('exec() 返回 stdout/code/durationMs', async () => {
    const { manager, clients } = makeSshManager({
      execStream: () => createExecStream({ stdout: 'hello\n', code: 0 }),
    });
    const result = await manager.exec('h1', { command: 'echo hello' });
    assert.equal(result.ok, true);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'hello\n');
    assert.equal(result.stderr, '');
    assert.equal(result.error, '');
    assert.equal(result.truncated.stdout, false);
    assert.equal(typeof result.durationMs, 'number');
    assert.deepEqual(clients[0].execCalls, ['echo hello']);
    await manager.dispose();
  });

  it('exec() 的 cwd 用单引号转义后前缀 cd', async () => {
    const { manager, clients } = makeSshManager();
    await manager.exec('h1', { command: 'ls -la', cwd: "/tmp/it's" });
    assert.equal(clients[0].execCalls[0], "cd '/tmp/it'\\''s' && ls -la");
    await manager.dispose();
  });

  it('exec() 非零退出码返回 ok:false', async () => {
    const { manager } = makeSshManager({ execStream: () => createExecStream({ stderr: 'no such file\n', code: 2 }) });
    const result = await manager.exec('h1', { command: 'cat /nope' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 2);
    assert.equal(result.stderr, 'no such file\n');
    assert.equal(result.error, '');
    await manager.dispose();
  });

  it('exec() 输出超过 256KB 时保留头尾并置 truncated', async () => {
    const body = 'HEAD-' + 'x'.repeat(300000) + '-TAIL';
    const { manager } = makeSshManager({ execStream: () => createExecStream({ stdout: body, code: 0 }) });
    const result = await manager.exec('h1', { command: 'cat big' });
    assert.equal(result.truncated.stdout, true);
    assert.equal(result.stdout.length, 262144);
    assert.equal(result.stdout.startsWith('HEAD-'), true);
    assert.equal(result.stdout.endsWith('-TAIL'), true);
    await manager.dispose();
  });

  it('exec() 未传 timeoutMs 时用 60s 默认值', async () => {
    const { manager } = makeSshManager({ execStream: () => createExecStream({ stdout: 'slow\n', code: 0, closeDelay: 150 }) });
    const result = await manager.exec('h1', { command: 'slow' });
    assert.equal(result.ok, true);
    assert.equal(result.stdout, 'slow\n');
    await manager.dispose();
  });

  it('exec() 超时结束 channel 并返回中文错误', async () => {
    const { manager, clients } = makeSshManager({ execStream: () => createExecStream({ neverClose: true }) });
    const result = await manager.exec('h1', { command: 'sleep 1000', timeoutMs: 120 });
    assert.equal(result.ok, false);
    assert.equal(result.code, null);
    assert.match(result.error, /命令执行超时（120ms）/);
    assert.ok(result.durationMs >= 100, '耗时应不小于超时值：' + result.durationMs);
    assert.ok(result.durationMs < 1500, '超时应尽快返回，不应等对端关闭：' + result.durationMs);
    assert.equal(clients[0].execCalls.length, 1);
    await manager.dispose();
  });

  it('exec() 把主机解析失败转成中文结果', async () => {
    const { manager } = makeSshManager({}, {
      resolveHost: async () => {
        throw new Error('主机「nope」不存在，请刷新主机列表');
      },
    });
    const result = await manager.exec('nope', { command: 'ls' });
    assert.equal(result.ok, false);
    assert.match(result.error, /主机「nope」不存在/);
    assert.equal((await manager.exec('nope', { command: '  ' })).error, '命令不能为空');
    await manager.dispose();
  });

  it('认证失败给出可读中文错误且保留 cause', async () => {
    const original = Object.assign(new Error('All configured authentication methods failed'), {
      level: 'client-authentication',
    });
    const { manager } = makeSshManager({ connectError: original });
    await assert.rejects(manager.acquire('h1'), (error) => {
      assert.match(error.message, /^连接 1\.2\.3\.4:22 失败：认证失败/);
      assert.equal(error.cause, original);
      assert.equal(error.code, 'SSH_CONNECT_FAILED');
      return true;
    });
    const proxied = await manager.exec('h1', { command: 'ls' });
    assert.equal(proxied.ok, false);
    assert.match(proxied.error, /认证失败/);
    await manager.dispose();
  });

  it('probe() 成功时解析平台与用户，且不占用连接池', async () => {
    const { manager, clients } = makeSshManager({
      remoteVer: 'OpenSSH_8.0',
      execStream: () => createExecStream({ stdout: 'Linux 5.10.0-1160 x86_64\nroot@demo-host\n' }),
    });
    const result = await manager.probe('h1');
    assert.equal(result.ok, true);
    assert.equal(result.platform, 'Linux 5.10.0-1160 x86_64');
    assert.equal(result.user, 'root');
    assert.equal(result.hostname, 'demo-host');
    assert.equal(result.serverVersion, 'OpenSSH_8.0');
    assert.equal(result.error, '');
    assert.match(result.message, /连接正常/);
    assert.equal(manager.size(), 0, 'probe 不应占用池');
    assert.equal(clients[0].ended, true);
    await manager.dispose();
  });

  it('probe() 失败不抛，返回 ok:false', async () => {
    const { manager } = makeSshManager({ connectError: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const result = await manager.probe('h1');
    assert.equal(result.ok, false);
    assert.match(result.error, /连接被拒绝/);
    assert.match(result.message, /连接 1\.2\.3\.4:22 失败/);
    assert.equal(result.serverVersion, '');
    await manager.dispose();
  });

  it('dispose() 后拒绝再建立连接', async () => {
    const { manager } = makeSshManager();
    await manager.dispose();
    await assert.rejects(manager.acquire('h1'), (error) => error.code === 'SSH_DISPOSED');
    assert.equal((await manager.exec('h1', { command: 'ls' })).errorCode, 'SSH_DISPOSED');
  });

  it('缺少 resolveHost 时立即报错', () => {
    expectThrowCode('createSshManager', () => createSshManager({}), 'INVALID_OPTIONS');
  });
});
// @AI-End w6Kj5 20261104 DSH

// @AI-Begin x4Pf7 20261104 DSH
after(() => {
  console.log('\n[session.test] 通过用例：' + passed);
});
// @AI-End x4Pf7 20261104 DSH
