// @AI-Begin G8t4Y 20261104 DSH
/**
 * Manual end-to-end smoke test for `lib/sftp.js` against a real Linux host.
 *
 * Not part of `npm test`: it needs a reachable SSH host. The host settings come
 * from `~/.dsh/dsh-ssh.json` (the legacy DSH file, shape
 * `{ hosts: [{ alias, host, port, user, auth: { kind, password } }] }`); the
 * password is only read into memory and never printed.
 *
 * Everything is created under `/tmp/dsh-ssh-test-<rand>` and removed again in
 * `finally`, so a failure cannot leave files behind on the host.
 *
 * Run with: `node test/manual/sftp-smoke.mjs`
 */

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const HOST_FILE = path.join(process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
  ? process.env.DSH_HOME.trim()
  : path.join(os.homedir(), '.dsh'), 'dsh-ssh.json');

/** Prefix of every line this script prints. */
const TAG = '[sftp-smoke]';

/** Collected failures; a non-empty list makes the process exit 1. */
const failures = [];

/**
 * Print one labelled result line.
 * @param label - what was checked.
 * @param detail - short detail (never contains credentials).
 */
function ok(label, detail = '') {
  console.log(TAG + ' ✔ ' + label + (detail === '' ? '' : ' — ' + detail));
}

/**
 * Record a failed expectation.
 * @param label - what was expected.
 * @param detail - observed value or error text.
 */
function fail(label, detail = '') {
  failures.push(label + (detail === '' ? '' : '：' + detail));
  console.error(TAG + ' ✖ ' + label + (detail === '' ? '' : ' — ' + detail));
}

/**
 * Assert one condition and record it instead of throwing.
 * @param condition - expected truthy value.
 * @param label - what was checked.
 * @param detail - optional detail for the failure message.
 */
function check(condition, label, detail = '') {
  if (condition) ok(label, detail);
  else fail(label, detail);
}

/** Silent logger: the smoke test only cares about its own output. */
const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * Read the first host from the legacy DSH SSH file.
 * @returns the host record (with password, in memory only).
 */
async function readLegacyHost() {
  const raw = await fsp.readFile(HOST_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  const hosts = Array.isArray(parsed?.hosts) ? parsed.hosts : [];
  const wanted = (process.env.DSH_SSH_SMOKE_ALIAS || '').trim();
  const found = wanted === ''
    ? hosts[0]
    : hosts.find((item) => String(item.alias ?? item.name ?? '').toLowerCase() === wanted.toLowerCase());
  if (found === undefined || found === null) {
    throw new Error(wanted === '' ? 'dsh-ssh.json 里没有主机' : 'dsh-ssh.json 里没有别名为 ' + wanted + ' 的主机');
  }
  return found;
}

/**
 * Deterministic binary payload so upload/download can be compared byte for byte.
 * @param bytes - payload length.
 * @returns the payload buffer.
 */
function makePayload(bytes) {
  const buffer = Buffer.alloc(bytes);
  for (let index = 0; index < bytes; index += 1) buffer[index] = (index * 31 + 7) & 0xff;
  return buffer;
}

/** Short hash used to compare payloads without dumping bytes. */
function digest(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
}

/**
 * Run the smoke test.
 * @returns the process exit code.
 */
async function main() {
  // --- dependencies -------------------------------------------------------
  let sshModule;
  let sftpModule;
  try {
    sshModule = await import('../../lib/ssh.js');
    sftpModule = await import('../../lib/sftp.js');
  } catch (error) {
    console.log(TAG + ' 跳过：lib/ssh.js 或 lib/sftp.js 还不可用（' + error.message + '）');
    return 0;
  }
  if (typeof sshModule.createSshManager !== 'function' || typeof sftpModule.createFileService !== 'function') {
    console.log(TAG + ' 跳过：createSshManager / createFileService 尚未导出');
    return 0;
  }

  let host;
  try {
    host = await readLegacyHost();
  } catch (error) {
    console.log(TAG + ' 跳过：读不到 ' + HOST_FILE + '（' + error.message + '）');
    return 0;
  }

  const hostLabel = String(host.alias ?? host.name ?? host.host ?? 'host');
  console.log(TAG + ' 目标主机 ' + hostLabel + ' · ' + host.user + '@' + host.host + ':' + (host.port ?? 22));

  const ssh = sshModule.createSshManager({
    resolveHost: async () => host,
    logger,
    idleMs: 60000,
  });
  const files = sftpModule.createFileService({ ssh, logger });

  const tag = crypto.randomBytes(4).toString('hex');
  const base = '/tmp/dsh-ssh-test-' + tag;
  const localDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sftp-smoke-'));
  let baseCreated = false;

  try {
    // --- mkdir + list ----------------------------------------------------
    const made = await files.mkdir('smoke', base);
    check(made.ok === true, 'mkdir ' + base, made.error);
    baseCreated = made.ok === true;

    const listing = await files.list('smoke', '/tmp');
    const names = listing.entries.map((entry) => entry.name);
    check(listing.error === '' && names.includes(path.posix.basename(base)), 'list /tmp 包含新建目录',
      listing.error === '' ? '共 ' + listing.total + ' 项' : listing.error);
    const baseEntry = listing.entries.find((entry) => entry.name === path.posix.basename(base));
    check(baseEntry !== undefined && baseEntry.type === 'dir' && baseEntry.modeText.startsWith('d'),
      '目录项类型与权限位', baseEntry === undefined ? '(缺失)' : baseEntry.type + ' ' + baseEntry.modeText);

    // --- writeText / readText / stat -------------------------------------
    const textPath = base + '/hello.txt';
    const text = '第一行\n第二行\n第三行\n';
    const written = await files.writeText('smoke', textPath, text);
    check(written.ok === true && written.size === Buffer.byteLength(text), 'writeText 写入 UTF-8 文本',
      written.error === '' ? written.size + ' 字节' : written.error);

    const preview = await files.readText('smoke', textPath);
    check(preview.error === '' && preview.text === text.trimEnd() && preview.totalLines === 3,
      'readText 内容与行数', preview.error === '' ? 'totalLines=' + preview.totalLines + ' mode=' + preview.modeText : preview.error);
    check(preview.binary === false && preview.modeText.startsWith('-'), 'readText 非二进制 + 文件权限位', preview.modeText);

    const paged = await files.readText('smoke', textPath, { offset: 1, limit: 1 });
    check(paged.text === '第二行', 'readText 行偏移', 'offset=1 → ' + JSON.stringify(paged.text));

    const stats = await files.stat('smoke', textPath);
    check(stats.error === undefined && stats.type === 'file' && stats.size === Buffer.byteLength(text),
      'stat 文件大小与类型', stats.error ?? stats.type + ' ' + stats.size);

    // --- 原子写：临时文件不得残留 ----------------------------------------
    const overwritten = await files.writeText('smoke', textPath, 'overwritten\n');
    const afterList = await files.list('smoke', base);
    const leftovers = afterList.entries.filter((entry) => entry.name.includes('.dsh-tmp-'));
    check(overwritten.ok === true && leftovers.length === 0, 'writeText 覆盖写不残留临时文件',
      'entries=' + afterList.entries.map((entry) => entry.name).join(','));

    // --- uploadLocal / downloadLocal -------------------------------------
    const payload = makePayload(160 * 1024);
    const localUpload = path.join(localDir, 'upload.bin');
    await fsp.writeFile(localUpload, payload);
    const uploaded = await files.uploadLocal('smoke', localUpload, base + '/upload.bin');
    check(uploaded.ok === true && uploaded.bytes === payload.length, 'uploadLocal 上传 160KB',
      uploaded.error === '' ? uploaded.bytes + ' 字节' : uploaded.error);

    const localBack = path.join(localDir, 'back.bin');
    const downloaded = await files.downloadLocal('smoke', base + '/upload.bin', localBack);
    const backBytes = downloaded.ok === true ? await fsp.readFile(localBack) : Buffer.alloc(0);
    check(downloaded.ok === true && backBytes.length === payload.length && Buffer.compare(backBytes, payload) === 0,
      'downloadLocal 内容一致', downloaded.error === '' ? 'sha256 ' + digest(backBytes) + ' == ' + digest(payload) : downloaded.error);

    // --- 流式接口（HTTP 下载/上传走的就是这两条路）-----------------------
    const streamUpload = await files.openWriteStream('smoke', base + '/stream.txt');
    if (streamUpload.error === '') {
      streamUpload.stream.end(Buffer.from('stream-upload\n'));
      const done = await streamUpload.done;
      check(done.ok === true && done.size === Buffer.byteLength('stream-upload\n'), 'openWriteStream done', done.error);
    } else {
      fail('openWriteStream 打开失败', streamUpload.error);
    }

    const streamRead = await files.openReadStream('smoke', base + '/stream.txt');
    if (streamRead.error === '') {
      const chunks = [];
      for await (const chunk of streamRead.stream) chunks.push(chunk);
      const received = Buffer.concat(chunks).toString('utf8');
      check(received === 'stream-upload\n', 'openReadStream 读回内容', JSON.stringify(received));
    } else {
      fail('openReadStream 打开失败', streamRead.error);
    }

    // --- mkdir / rename / remove -----------------------------------------
    const sub = base + '/sub';
    const madeSub = await files.mkdir('smoke', sub);
    check(madeSub.ok === true, 'mkdir 子目录', madeSub.error);

    const renamed = await files.rename('smoke', textPath, sub + '/moved.txt');
    check(renamed.ok === true, 'rename hello.txt → sub/moved.txt', renamed.error);
    const moved = await files.readText('smoke', sub + '/moved.txt');
    check(moved.text === 'overwritten', 'rename 后内容仍在', JSON.stringify(moved.text));

    const removedFile = await files.remove('smoke', sub + '/moved.txt');
    check(removedFile.ok === true && removedFile.removed === 1, 'remove 单个文件', removedFile.error);

    const refused = await files.remove('smoke', base, { recursive: false });
    check(refused.ok === false && refused.error !== '', 'remove 非空目录被拒绝（无 recursive）', refused.error);

    const removedTree = await files.remove('smoke', base, { recursive: true });
    check(removedTree.ok === true && removedTree.removed >= 5, 'remove 递归删除整棵树',
      removedTree.error === '' ? 'removed=' + removedTree.removed : removedTree.error);
    baseCreated = baseCreated && removedTree.ok !== true;

    // --- 错误路径 --------------------------------------------------------
    const relative = await files.list('smoke', 'relative/path');
    check(relative.error === '路径必须是绝对路径', '相对路径被拒绝', relative.error);
    const missing = await files.stat('smoke', base + '/ghost.txt');
    check(typeof missing.error === 'string' && missing.error.includes('不存在'), '缺失文件返回中文 error', missing.error);

    console.log(TAG + ' 目标目录已清理：' + (!baseCreated ? 'yes' : 'no'));
  } catch (error) {
    fail('冒烟脚本异常', error && error.stack ? error.stack : String(error));
  } finally {
    if (baseCreated) {
      try {
        await files.remove('smoke', base, { recursive: true });
        console.log(TAG + ' 清理残留目录 ' + base);
      } catch {
        console.error(TAG + ' 清理失败，请手动删除 ' + base);
      }
    }
    try {
      await files.dispose();
    } catch {
      // ignore
    }
    try {
      await ssh.dispose();
    } catch {
      // ignore
    }
    await fsp.rm(localDir, { recursive: true, force: true });
  }

  if (failures.length === 0) {
    console.log(TAG + ' 全部通过');
    return 0;
  }
  console.log(TAG + failures.length + ' 项失败：');
  for (const item of failures) console.log('  - ' + item);
  return 1;
}
// @AI-End G8t4Y 20261104 DSH

// @AI-Begin H2w6P 20261104 DSH
main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(TAG + ' 未捕获异常：' + (error && error.stack ? error.stack : String(error)));
    process.exit(1);
  },
);
// @AI-End H2w6P 20261104 DSH
