// @AI-Begin y9Vr3 20261104 DSH
/**
 * Manual smoke test for the ssh-terminal Host core (ssh-core).
 *
 * Reads the real Linux host out of `~/.dsh/dsh-ssh.json` (never prints the
 * password), then exercises the public contract end to end:
 * probe -> exec -> cwd -> lease.sftp -> exec timeout -> PTY open/write/read/
 * resize -> close. Everything written on the remote side lives under
 * `/tmp/dsh-ssh-smoke-<random>` and is removed before the script exits.
 *
 * Run manually only: node test/manual/ssh-core-smoke.mjs
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createSessionManager } from '../../lib/session.js';
import { createSshManager } from '../../lib/ssh.js';
// @AI-End y9Vr3 20261104 DSH

// @AI-Begin z2Qd7 20261104 DSH
/** Absolute path of the legacy host list this smoke script borrows from. */
const CONFIG_PATH = join(homedir(), '.dsh', 'dsh-ssh.json');

/** Strips the ANSI escapes a PTY emits so the output stays readable. */
const ANSI_PATTERN = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r/g;

/** Remote scratch directory (unique per run). */
const REMOTE_DIR = '/tmp/dsh-ssh-smoke-' + randomBytes(4).toString('hex');

/**
 * Print one indented section line.
 * @param label - section label.
 * @param value - text to print.
 * @returns void
 */
function say(label, value = '') {
  console.log('[' + label + ']' + (value === '' ? '' : ' ' + value));
}

/**
 * Drop ANSI escapes and trim.
 * @param text - raw PTY text.
 * @returns the readable text.
 */
function clean(text) {
  return String(text ?? '').replace(ANSI_PATTERN, '').trim();
}
// @AI-End z2Qd7 20261104 DSH

// @AI-Begin a6Mf2 20261104 DSH
/**
 * Read the first host of `~/.dsh/dsh-ssh.json` into a store-shaped record.
 * @returns the resolved host record.
 */
async function loadHostRecord() {
  const raw = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
  const host = Array.isArray(raw.hosts) ? raw.hosts[0] : null;
  if (host === null || host === undefined) throw new Error('~/.dsh/dsh-ssh.json 里没有主机');
  return {
    host: String(host.host ?? ''),
    port: Number(host.port ?? 22),
    username: String(host.user ?? host.username ?? ''),
    password: typeof host.auth?.password === 'string' ? host.auth.password : '',
    auth: { kind: typeof host.auth?.kind === 'string' ? host.auth.kind : 'password' },
    readyTimeout: 15000,
  };
}

/**
 * Poll a PTY session until one marker shows up in its output.
 * @param sessions - session manager.
 * @param id - session id.
 * @param marker - text to look for.
 * @param timeoutMs - polling budget.
 * @returns `{ text, cursor }` accumulated so far.
 */
async function waitForOutput(sessions, id, marker, timeoutMs) {
  const started = Date.now();
  let cursor = 0;
  let text = '';
  while (Date.now() - started < timeoutMs) {
    const chunk = sessions.read(id, { since: cursor, maxBytes: 65536 });
    cursor = chunk.cursor;
    text += chunk.data;
    if (text.includes(marker)) return { text, cursor };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { text: text + '\n（等待超时）', cursor };
}
// @AI-End a6Mf2 20261104 DSH

// @AI-Begin b4Tc8 20261104 DSH
async function main() {
  const record = await loadHostRecord();
  say('config', record.username + '@' + record.host + ':' + record.port + '（密码已隐藏）');

  const ssh = createSshManager({
    resolveHost: async () => record,
    logger: null,
    idleMs: 60000,
    readyTimeoutMs: 15000,
  });
  const sessions = createSessionManager({ ssh, logger: null, idleMs: 0 });
  let sessionId = null;
  let failing = null;

  try {
    // --- connect + probe ---------------------------------------------------
    const probeStarted = Date.now();
    const probe = await ssh.probe('smoke');
    say('probe', 'ok=' + probe.ok + ' latency=' + probe.latencyMs + 'ms（总 ' + (Date.now() - probeStarted) + 'ms）');
    say('probe.platform', probe.platform);
    say('probe.user@host', probe.user + '@' + probe.hostname);
    say('probe.serverVersion', probe.serverVersion || '（取不到）');
    if (!probe.ok) throw new Error('探活失败：' + probe.error);

    // --- exec --------------------------------------------------------------
    const run = await ssh.exec('smoke', { command: 'id -un; uname -s -r -m; echo SMOKE_EXEC_OK' });
    say('exec', 'ok=' + run.ok + ' code=' + run.code + ' duration=' + run.durationMs + 'ms');
    process.stdout.write(run.stdout.trim() + '\n');
    if (run.stderr.trim() !== '') say('exec.stderr', run.stderr.trim());
    if (!run.ok) throw new Error('exec 失败：' + run.error);

    // --- cwd + temp dir ----------------------------------------------------
    const setup = await ssh.exec('smoke', {
      command: 'mkdir -p ' + REMOTE_DIR + " && printf 'hello-from-dsh' > " + REMOTE_DIR + '/a.txt && pwd',
      cwd: '/tmp',
    });
    say('exec.cwd', 'ok=' + setup.ok + ' pwd=' + setup.stdout.trim());
    if (!setup.ok) throw new Error('创建临时目录失败：' + setup.error);
    const readBack = await ssh.exec('smoke', { command: 'cat ' + REMOTE_DIR + '/a.txt' });
    say('exec.cat', JSON.stringify(readBack.stdout.trim()));

    // --- lease.sftp --------------------------------------------------------
    const entries = await ssh.withLease('smoke', async (lease) => {
      const sftp = await lease.sftp(10000);
      return new Promise((resolve, reject) => {
        sftp.readdir('/tmp', (error, list) => (error ? reject(error) : resolve(list.length)));
      });
    });
    say('sftp', '/tmp 条目数=' + entries);

    // --- exec timeout ------------------------------------------------------
    const timed = await ssh.exec('smoke', { command: 'sleep 5', timeoutMs: 800 });
    say('exec.timeout', 'ok=' + timed.ok + ' error=' + JSON.stringify(timed.error) + ' duration=' + timed.durationMs + 'ms');

    // --- PTY ---------------------------------------------------------------
    const opened = await sessions.open({ hostId: 'smoke', cols: 100, rows: 30, name: 'smoke' });
    sessionId = opened.id;
    say('pty.open', 'id=' + opened.id + ' status=' + opened.status + ' ' + opened.cols + 'x' + opened.rows);
    const first = await waitForOutput(sessions, sessionId, '@', 8000);
    say('pty.banner', JSON.stringify(clean(first.text).slice(-120)));
    await sessions.write(sessionId, 'echo PTY_SMOKE_$((6*7))\r');
    const echoed = await waitForOutput(sessions, sessionId, 'PTY_SMOKE_42', 8000);
    say('pty.echo', JSON.stringify(clean(echoed.text).slice(-160)));
    if (!echoed.text.includes('PTY_SMOKE_42')) throw new Error('PTY 回显未收到 PTY_SMOKE_42');
    const resized = await sessions.resize(sessionId, 90, 28);
    say('pty.resize', 'ok=' + resized.ok + ' -> ' + resized.cols + 'x' + resized.rows);
    await sessions.write(sessionId, 'echo WINSIZE_$(tput cols)x$(tput lines)\r');
    const size = await waitForOutput(sessions, sessionId, 'WINSIZE_', 8000);
    say('pty.pipe', JSON.stringify(clean(size.text).slice(-120)));
    const closed = await sessions.close(sessionId, '冒烟结束');
    say('pty.close', 'ok=' + closed.ok + ' has=' + sessions.has(sessionId));
    sessionId = null;
    say('session.size', ssh.size());
  } catch (error) {
    failing = error;
  } finally {
    if (sessionId !== null) {
      await sessions.close(sessionId, '冒烟异常退出').catch(() => {});
    }
    // Remote cleanup: only the directory this run created.
    const cleanup = await ssh.exec('smoke', { command: 'rm -rf ' + REMOTE_DIR + ' && (test -e ' + REMOTE_DIR + ' && echo STILL_THERE || echo GONE)' });
    say('cleanup', JSON.stringify(cleanup.stdout.trim()) + ' ok=' + cleanup.ok);
    await sessions.dispose();
    await ssh.dispose();
  }

  if (failing !== null) throw failing;
  say('result', 'all ok');
}

main().catch((error) => {
  console.error('[smoke] 失败：' + (error instanceof Error ? error.message : String(error)));
  if (error?.cause !== undefined) console.error('[smoke] cause：' + String(error.cause?.message ?? error.cause));
  process.exitCode = 1;
});
// @AI-End b4Tc8 20261104 DSH
