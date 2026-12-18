// @AI-Begin M4n7B 20261104 DSH
/**
 * Unit tests for `lib/sftp.js`.
 *
 * No network and no real SSH: an in-memory fake SFTP wrapper plus a fake
 * `SshManager` are injected, so every code path (permissions, binary detection,
 * temporary-file writes, recursive delete, error shapes, lease release) is
 * exercised deterministically.
 *
 * Run with: `node test/sftp.test.mjs`
 */

import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';

import { createFileService } from '../lib/sftp.js';
// @AI-End M4n7B 20261104 DSH

// @AI-Begin R6s1G 20261104 DSH
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

/** ssh2-compatible error: `code` is the SFTP status name. */
function sftpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** Run a callback out of the current tick, like a real SFTP round trip. */
function queue(fn) {
  setImmediate(fn);
}

/** Parent path of an absolute fake path. */
function fakeParent(value) {
  const index = value.lastIndexOf('/');
  return index <= 0 ? '/' : value.slice(0, index);
}

/** Last segment of an absolute fake path. */
function fakeBase(value) {
  const index = value.lastIndexOf('/');
  return index < 0 ? value : value.slice(index + 1);
}

/**
 * In-memory SFTP wrapper that mimics the subset used by lib/sftp.js:
 * readdir / stat / lstat / readFile / writeFile / mkdir / rmdir / unlink /
 * rename / createReadStream / createWriteStream.
 */
function createFakeSftp() {
  const nodes = new Map();
  const operations = [];
  const writes = [];
  const renames = [];
  const fake = { operations, writes, renames, renameError: null, writeStreamError: null, ended: 0 };

  // ssh2's SFTPWrapper.end() closes the channel; counting it proves that no
  // channel is leaked per operation (the remote server caps channels per
  // connection, so a leak breaks the 10th operation).
  fake.end = () => {
    fake.ended += 1;
  };

  function ensureDir(target, mode = S_IFDIR | 0o755) {
    if (target === '/') {
      if (!nodes.has('/')) nodes.set('/', { type: 'dir', mode, uid: 0, gid: 0, mtime: 1700000000 });
      return;
    }
    ensureDir(fakeParent(target));
    if (!nodes.has(target)) nodes.set(target, { type: 'dir', mode, uid: 0, gid: 0, mtime: 1700000000 });
  }

  function putFile(target, content, mode = S_IFREG | 0o644) {
    ensureDir(fakeParent(target));
    const data = Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(content, 'utf8');
    nodes.set(target, { type: 'file', data, mode, uid: 0, gid: 0, mtime: 1700000000 });
  }

  function putLink(target, linkTarget, mode = S_IFLNK | 0o777) {
    ensureDir(fakeParent(target));
    nodes.set(target, { type: 'link', target: linkTarget, mode, uid: 0, gid: 0, mtime: 1700000000 });
  }

  function statsOf(target, node) {
    return {
      mode: node.mode,
      uid: node.uid ?? 0,
      gid: node.gid ?? 0,
      size: node.type === 'file' ? node.data.length : 0,
      atime: node.mtime,
      mtime: node.mtime,
      path: target,
    };
  }

  function resolve(target, followLinks) {
    const node = nodes.get(target);
    if (!node) throw sftpError('NO_SUCH_FILE', 'No such file');
    if (followLinks && node.type === 'link') {
      const linked = nodes.get(node.target);
      if (!linked) throw sftpError('NO_SUCH_FILE', 'No such file');
      return { target: node.target, node: linked };
    }
    return { target, node };
  }

  fake.ensureDir = ensureDir;
  fake.putFile = putFile;
  fake.putLink = putLink;
  fake.paths = () => Array.from(nodes.keys()).sort();
  fake.readText = (target) => {
    const node = nodes.get(target);
    return node && node.type === 'file' ? node.data.toString('utf8') : null;
  };

  fake.readdir = (target, callback) => {
    operations.push('readdir');
    queue(() => {
      const node = nodes.get(target);
      if (!node) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
      if (node.type !== 'dir') return callback(sftpError('FAILURE', 'Not a directory'));
      const list = [];
      for (const [childPath, child] of nodes) {
        if (childPath === '/' || fakeParent(childPath) !== target) continue;
        list.push({ filename: fakeBase(childPath), longname: childPath, attrs: statsOf(childPath, child) });
      }
      return callback(undefined, list);
    });
  };

  fake.stat = (target, callback) => {
    operations.push('stat');
    queue(() => {
      try {
        const found = resolve(target, true);
        callback(undefined, statsOf(found.target, found.node));
      } catch (error) {
        callback(error);
      }
    });
  };

  fake.lstat = (target, callback) => {
    operations.push('lstat');
    queue(() => {
      try {
        const found = resolve(target, false);
        callback(undefined, statsOf(found.target, found.node));
      } catch (error) {
        callback(error);
      }
    });
  };

  fake.readFile = (target, callback) => {
    operations.push('readFile');
    queue(() => {
      try {
        const found = resolve(target, true);
        if (found.node.type !== 'file') throw sftpError('FAILURE', 'Is a directory');
        callback(undefined, Buffer.from(found.node.data));
      } catch (error) {
        callback(error);
      }
    });
  };

  fake.writeFile = (target, data, callback) => {
    operations.push('writeFile');
    writes.push({ path: target, data: Buffer.from(data) });
    queue(() => {
      if (!nodes.has(fakeParent(target))) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
      nodes.set(target, { type: 'file', data: Buffer.from(data), mode: S_IFREG | 0o644, uid: 0, gid: 0, mtime: 1700000001 });
      return callback(undefined);
    });
  };

  fake.mkdir = (target, callback) => {
    operations.push('mkdir');
    queue(() => {
      if (nodes.has(target)) return callback(sftpError('FAILURE', 'Failure'));
      if (!nodes.has(fakeParent(target))) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
      nodes.set(target, { type: 'dir', mode: S_IFDIR | 0o755, uid: 0, gid: 0, mtime: 1700000000 });
      return callback(undefined);
    });
  };

  fake.rmdir = (target, callback) => {
    operations.push('rmdir');
    queue(() => {
      const node = nodes.get(target);
      if (!node) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
      if (node.type !== 'dir') return callback(sftpError('FAILURE', 'Not a directory'));
      for (const childPath of nodes.keys()) {
        if (childPath !== '/' && fakeParent(childPath) === target) {
          return callback(sftpError('FAILURE', 'Directory not empty'));
        }
      }
      nodes.delete(target);
      return callback(undefined);
    });
  };

  fake.unlink = (target, callback) => {
    operations.push('unlink');
    queue(() => {
      if (!nodes.has(target)) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
      nodes.delete(target);
      return callback(undefined);
    });
  };

  fake.rename = (from, to, callback) => {
    operations.push('rename');
    renames.push({ from, to });
    queue(() => {
      if (fake.renameError !== null) return callback(fake.renameError);
      const node = nodes.get(from);
      if (!node) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
      if (nodes.has(to)) return callback(sftpError('FAILURE', 'Failure'));
      if (!nodes.has(fakeParent(to))) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
      nodes.set(to, node);
      nodes.delete(from);
      for (const childPath of Array.from(nodes.keys())) {
        if (childPath.startsWith(from + '/')) {
          const moved = to + childPath.slice(from.length);
          nodes.set(moved, nodes.get(childPath));
          nodes.delete(childPath);
        }
      }
      return callback(undefined);
    });
  };

  fake.createReadStream = (target, options = {}) => {
    operations.push('createReadStream');
    const stream = new Readable({ read() {} });
    queue(() => {
      const node = nodes.get(target);
      if (!node || node.type !== 'file') {
        stream.destroy(sftpError('NO_SUCH_FILE', 'No such file'));
        return;
      }
      const start = Number.isInteger(options.start) ? options.start : 0;
      const end = Number.isInteger(options.end) ? Math.min(options.end, node.data.length - 1) : node.data.length - 1;
      stream.push(start > end ? Buffer.alloc(0) : node.data.subarray(start, end + 1));
      stream.push(null);
    });
    return stream;
  };

  fake.createWriteStream = (target) => {
    operations.push('createWriteStream');
    const chunks = [];
    return new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
      final(callback) {
        if (fake.writeStreamError !== null) return callback(fake.writeStreamError);
        if (!nodes.has(fakeParent(target))) return callback(sftpError('NO_SUCH_FILE', 'No such file'));
        nodes.set(target, { type: 'file', data: Buffer.concat(chunks), mode: S_IFREG | 0o644, uid: 0, gid: 0, mtime: 1700000002 });
        return callback();
      },
    });
  };

  return fake;
}
// @AI-End R6s1G 20261104 DSH

// @AI-Begin U8v3D 20261104 DSH
/** Fake `SshManager` that counts acquisitions and releases. */
function createFakeSsh(sftp) {
  const state = { acquired: 0, released: 0, hosts: [] };
  function makeLease(hostId) {
    let cached = null;
    return {
      hostId,
      connection: { fake: true },
      async sftp() {
        if (cached === null) cached = sftp;
        return cached;
      },
      release() {
        state.released += 1;
      },
    };
  }
  const ssh = {
    state,
    async acquire(hostId) {
      state.acquired += 1;
      state.hosts.push(hostId);
      return makeLease(hostId);
    },
    async withLease(hostId, fn) {
      const lease = await ssh.acquire(hostId);
      try {
        return await fn(lease);
      } finally {
        lease.release();
      }
    },
    size() {
      return state.acquired - state.released;
    },
    async dispose() {},
  };
  return ssh;
}

/** Build one service over a fresh fake filesystem. */
function setup(options = {}) {
  const sftp = createFakeSftp();
  if (typeof options.seed === 'function') options.seed(sftp);
  const ssh = createFakeSsh(sftp);
  const logs = [];
  const logger = {
    info: (message) => logs.push(['info', message]),
    warn: (message) => logs.push(['warn', message]),
    error: (message) => logs.push(['error', message]),
  };
  const service = createFileService({
    ssh,
    logger,
    maxPreviewBytes: options.maxPreviewBytes,
    maxListEntries: options.maxListEntries,
  });
  return { sftp, ssh, service, logs };
}
// @AI-End U8v3D 20261104 DSH

// @AI-Begin W2x9K 20261104 DSH
test('list: 目录在前、权限位转文本、parent 与 mtime 正确', async () => {
  const { service, ssh } = setup({
    seed: (sftp) => {
      sftp.putFile('/srv/a.txt', 'hello\n');
      sftp.putFile('/srv/exe.sh', '#!/bin/sh\n', S_IFREG | 0o755);
      sftp.ensureDir('/srv/sub', S_IFDIR | 0o750);
      sftp.putLink('/srv/link', '/srv/a.txt');
    },
  });
  const result = await service.list('h1', '/srv');
  assert.equal(result.error, '');
  assert.equal(result.path, '/srv');
  assert.equal(result.parent, '/');
  assert.equal(result.total, 4);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.entries.map((entry) => entry.name), ['sub', 'link', 'a.txt', 'exe.sh']);

  const dir = result.entries[0];
  assert.equal(dir.type, 'dir');
  assert.equal(dir.modeText, 'drwxr-x---');
  assert.equal(dir.path, '/srv/sub');

  const link = result.entries[1];
  assert.equal(link.type, 'link');
  assert.equal(link.modeText, 'lrwxrwxrwx');

  const file = result.entries[2];
  assert.equal(file.type, 'file');
  assert.equal(file.modeText, '-rw-r--r--');
  assert.equal(file.size, 6);
  assert.equal(file.mtime, 1700000000 * 1000);
  assert.equal(ssh.state.released, 1);
});

test('list: 超过 maxListEntries 时截断并保留 total', async () => {
  const { service } = setup({
    maxListEntries: 2,
    seed: (sftp) => {
      for (let index = 0; index < 5; index += 1) sftp.putFile('/many/file' + index, 'x');
    },
  });
  const result = await service.list('h1', '/many');
  assert.equal(result.error, '');
  assert.equal(result.total, 5);
  assert.equal(result.entries.length, 2);
  assert.equal(result.truncated, true);
});

test('list: 目录不存在 / 相对路径 / 缺 hostId 都返回中文 error 且不抛', async () => {
  const { service, ssh } = setup();
  const missing = await service.list('h1', '/nope');
  assert.deepEqual(missing.entries, []);
  assert.match(missing.error, /列目录失败/);
  assert.match(missing.error, /不存在/);

  const relative = await service.list('h1', 'relative/path');
  assert.equal(relative.error, '路径必须是绝对路径');

  const noHost = await service.list('', '/');
  assert.match(noHost.error, /主机标识/);
  // 只有第一次真正借了连接，相对路径与缺 hostId 都在握手前被挡住。
  assert.equal(ssh.state.acquired, 1);
  assert.equal(ssh.state.released, 1);
});
// @AI-End W2x9K 20261104 DSH

// @AI-Begin X5y8Q 20261104 DSH
test('stat: 文件/目录/链接类型与缺失路径的错误', async () => {
  const { service } = setup({
    seed: (sftp) => {
      sftp.putFile('/data/one.txt', 'one');
      sftp.ensureDir('/data/dir');
      sftp.putLink('/data/alias', '/data/one.txt');
    },
  });
  const file = await service.stat('h1', '/data/one.txt');
  assert.equal(file.name, 'one.txt');
  assert.equal(file.path, '/data/one.txt');
  assert.equal(file.type, 'file');
  assert.equal(file.modeText, '-rw-r--r--');
  assert.equal(file.size, 3);
  assert.equal(file.uid, 0);
  assert.equal(file.gid, 0);

  const dir = await service.stat('h1', '/data/dir');
  assert.equal(dir.type, 'dir');
  assert.equal(dir.modeText, 'drwxr-xr-x');

  const link = await service.stat('h1', '/data/alias');
  assert.equal(link.type, 'link');
  assert.equal(link.modeText, 'lrwxrwxrwx');

  const missing = await service.stat('h1', '/data/none');
  assert.equal(missing.error !== '', true);
  assert.match(missing.error, /不存在/);

  const relative = await service.stat('h1', 'one.txt');
  assert.equal(relative.error, '路径必须是绝对路径');
});
// @AI-End X5y8Q 20261104 DSH

// @AI-Begin Y1z4T 20261104 DSH
test('readText: 行偏移 / limit / totalLines / truncated', async () => {
  const lines = Array.from({ length: 10 }, (_value, index) => 'line' + (index + 1));
  const { service } = setup({ seed: (sftp) => sftp.putFile('/log/app.log', lines.join('\n') + '\n') });

  // CONTRACT §5：offset 是 1 基起始行号，offset<=0/未传 等价于第 1 行。
  const page = await service.readText('h1', '/log/app.log', { offset: 0, limit: 3 });
  assert.equal(page.error, '');
  assert.equal(page.text, 'line1\nline2\nline3');
  assert.equal(page.totalLines, 10);
  assert.equal(page.truncated, true);
  assert.equal(page.offset, 1);
  assert.equal(page.limit, 3);
  assert.equal(page.binary, false);
  assert.equal(page.encoding, 'utf-8');
  assert.equal(page.modeText, '-rw-r--r--');
  assert.equal(page.size, Buffer.byteLength(lines.join('\n') + '\n'));

  const explicit = await service.readText('h1', '/log/app.log', { offset: 1, limit: 2 });
  assert.equal(explicit.text, 'line1\nline2');
  assert.equal(explicit.offset, 1);

  const next = await service.readText('h1', '/log/app.log', { offset: 4, limit: 3 });
  assert.equal(next.text, 'line4\nline5\nline6');
  assert.equal(next.offset, 4);

  const last = await service.readText('h1', '/log/app.log', { offset: 10, limit: 5 });
  assert.equal(last.text, 'line10');
  assert.equal(last.truncated, false);

  const beyond = await service.readText('h1', '/log/app.log', { offset: 99, limit: 5 });
  assert.equal(beyond.text, '');
  assert.equal(beyond.truncated, false);
  assert.equal(beyond.offset, 99);
});

test('readText: 二进制检测（NUL / 非 UTF-8）与 UTF-8 中文', async () => {
  const { service } = setup({
    seed: (sftp) => {
      sftp.putFile('/bin/nul.dat', Buffer.from([0x61, 0x00, 0x62, 0x63]));
      sftp.putFile('/bin/random.dat', Buffer.alloc(64, 0xff));
      sftp.putFile('/bin/gbk.txt', Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xc4, 0xda, 0xc8, 0xdd, 0xb2, 0xe2, 0xca, 0xd4, 0xd3, 0xc3, 0xc0, 0xfd]));
      sftp.putFile('/txt/zh.txt', '第一行\n第二行\n');
    },
  });

  const nul = await service.readText('h1', '/bin/nul.dat');
  assert.equal(nul.binary, true);
  assert.equal(nul.encoding, 'binary');
  assert.equal(nul.text, '');
  assert.equal(nul.totalLines, null);

  const random = await service.readText('h1', '/bin/random.dat');
  assert.equal(random.binary, true);

  const gbk = await service.readText('h1', '/bin/gbk.txt');
  assert.equal(gbk.binary, true);

  const zh = await service.readText('h1', '/txt/zh.txt');
  assert.equal(zh.binary, false);
  assert.equal(zh.text, '第一行\n第二行');
  assert.equal(zh.totalLines, 2);

  const missing = await service.readText('h1', '/txt/none.txt');
  assert.match(missing.error, /读取文件失败/);
  const relative = await service.readText('h1', 'zh.txt');
  assert.equal(relative.error, '路径必须是绝对路径');
});

test('readText: 超过 maxPreviewBytes 时按字节截断，totalLines 未知', async () => {
  const { service } = setup({
    maxPreviewBytes: 8,
    seed: (sftp) => sftp.putFile('/big.txt', 'abcdefghijklmnop'),
  });
  const result = await service.readText('h1', '/big.txt');
  assert.equal(result.error, '');
  assert.equal(result.size, 16);
  assert.equal(result.text, 'abcdefgh');
  assert.equal(result.truncated, true);
  assert.equal(result.totalLines, null);
});
// @AI-End Y1z4T 20261104 DSH

// @AI-Begin Z7c2M 20261104 DSH
test('writeText: 先写临时文件再 rename，目标内容正确且无残留', async () => {
  const { service, sftp } = setup({ seed: (fake) => fake.ensureDir('/notes') });
  const content = '你好\n世界\n';
  const result = await service.writeText('h1', '/notes/a.txt', content);
  assert.deepEqual(result, { ok: true, path: '/notes/a.txt', size: Buffer.byteLength(content), error: '' });
  assert.equal(sftp.readText('/notes/a.txt'), content);
  assert.equal(sftp.paths().some((entry) => entry.includes('.dsh-tmp-')), false);
  assert.deepEqual(sftp.operations.slice(-2), ['writeFile', 'rename']);
  const written = sftp.writes.at(-1);
  assert.match(written.path, /^\/notes\/a\.txt\.dsh-tmp-[0-9a-f]{8}$/);
  assert.deepEqual(sftp.renames.at(-1), { from: written.path, to: '/notes/a.txt' });
});

test('writeText: rename 失败时清理临时文件并返回中文 error', async () => {
  const { service, sftp } = setup({ seed: (fake) => fake.ensureDir('/notes') });
  sftp.renameError = sftpError('FAILURE', 'Failure');
  const result = await service.writeText('h1', '/notes/a.txt', 'x');
  assert.equal(result.ok, false);
  assert.match(result.error, /写入文件失败/);
  assert.equal(sftp.paths().some((entry) => entry.includes('.dsh-tmp-')), false);
  assert.equal(sftp.paths().includes('/notes/a.txt'), false);

  const badText = await service.writeText('h1', '/notes/b.txt', 42);
  assert.equal(badText.ok, false);
  assert.match(badText.error, /必须是字符串/);
});

test('writeText: 上级目录不存在时报中文错误', async () => {
  const { service } = setup();
  const result = await service.writeText('h1', '/missing/a.txt', 'x');
  assert.equal(result.ok, false);
  assert.match(result.error, /写入文件失败/);
});
// @AI-End Z7c2M 20261104 DSH

// @AI-Begin A3f6R 20261104 DSH
test('mkdir / rename: 成功与中文错误路径', async () => {
  const { service, sftp } = setup({ seed: (fake) => fake.ensureDir('/work') });
  const created = await service.mkdir('h1', '/work/new');
  assert.deepEqual(created, { ok: true, error: '' });
  assert.equal(sftp.paths().includes('/work/new'), true);

  const duplicate = await service.mkdir('h1', '/work/new');
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /创建目录失败/);

  const relative = await service.mkdir('h1', 'new');
  assert.equal(relative.error, '路径必须是绝对路径');

  const renamed = await service.rename('h1', '/work/new', '/work/renamed');
  assert.deepEqual(renamed, { ok: true, error: '' });
  assert.equal(sftp.paths().includes('/work/renamed'), true);

  const badTarget = await service.rename('h1', '/work/renamed', 'relative');
  assert.equal(badTarget.error, '路径必须是绝对路径');

  const missing = await service.rename('h1', '/work/ghost', '/work/x');
  assert.equal(missing.ok, false);
  assert.match(missing.error, /重命名失败/);
  assert.match(missing.error, /不存在/);
});

test('remove: 非空目录需要 recursive，递归删除返回条目数', async () => {
  const { service, sftp } = setup({
    seed: (fake) => {
      fake.ensureDir('/tree');
      fake.putFile('/tree/a.txt', 'a');
      fake.ensureDir('/tree/sub');
      fake.putFile('/tree/sub/b.txt', 'b');
      fake.putFile('/tree/sub/c.txt', 'c');
    },
  });

  const refused = await service.remove('h1', '/tree', { recursive: false });
  assert.equal(refused.ok, false);
  assert.equal(refused.removed, 0);
  assert.match(refused.error, /递归删除/);
  assert.equal(sftp.paths().includes('/tree'), true);

  const removed = await service.remove('h1', '/tree', { recursive: true });
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, 5);
  assert.equal(sftp.paths().includes('/tree'), false);
  assert.equal(sftp.paths().filter((entry) => entry.startsWith('/tree')).length, 0);

  const root = await service.remove('h1', '/', { recursive: true });
  assert.equal(root.ok, false);
  assert.match(root.error, /根目录/);

  const relative = await service.remove('h1', 'tree', { recursive: true });
  assert.equal(relative.error, '路径必须是绝对路径');

  const ghost = await service.remove('h1', '/ghost');
  assert.equal(ghost.ok, false);
  assert.match(ghost.error, /不存在/);
});

test('remove: 删除普通文件与符号链接', async () => {
  const { service, sftp } = setup({
    seed: (fake) => {
      fake.putFile('/flat/one.txt', 'one');
      fake.putFile('/flat/target.txt', 'target');
      fake.putLink('/flat/alias', '/flat/target.txt');
    },
  });
  const file = await service.remove('h1', '/flat/one.txt');
  assert.equal(file.ok, true);
  assert.equal(file.removed, 1);

  const link = await service.remove('h1', '/flat/alias');
  assert.equal(link.ok, true);
  assert.equal(sftp.paths().includes('/flat/alias'), false);
  assert.equal(sftp.paths().includes('/flat/target.txt'), true);
});
// @AI-End A3f6R 20261104 DSH

// @AI-Begin B9h5N 20261104 DSH
test('openReadStream: 读完自动释放 lease，release 幂等', async () => {
  const { service, ssh } = setup({ seed: (fake) => fake.putFile('/files/readme.txt', 'abcdef') });
  const opened = await service.openReadStream('h1', '/files/readme.txt');
  assert.equal(opened.error, '');
  assert.equal(opened.size, 6);
  assert.equal(opened.modeText, '-rw-r--r--');
  assert.equal(typeof opened.lease.release, 'function');
  assert.equal(ssh.state.released, 0);

  const chunks = [];
  for await (const chunk of opened.stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'abcdef');

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ssh.state.released, 1);
  await opened.lease.release();
  assert.equal(ssh.state.released, 1);
});

test('openReadStream: 目录与缺失路径返回中文 error', async () => {
  const { service, ssh } = setup({
    seed: (fake) => {
      fake.ensureDir('/files/dir');
      fake.putFile('/files/one.txt', 'x');
    },
  });
  const dir = await service.openReadStream('h1', '/files/dir');
  assert.equal(dir.stream, null);
  assert.match(dir.error, /目录/);
  assert.equal(ssh.state.released, 1);

  const missing = await service.openReadStream('h1', '/files/none.txt');
  assert.equal(missing.stream, null);
  assert.match(missing.error, /不存在/);
  assert.equal(ssh.state.released, 2);

  const relative = await service.openReadStream('h1', 'one.txt');
  assert.equal(relative.error, '路径必须是绝对路径');
  assert.equal(ssh.state.released, 2);
});

test('openWriteStream: done 报告字节数与结果，lease 只释放一次', async () => {
  const { service, sftp, ssh } = setup({ seed: (fake) => fake.ensureDir('/upload') });
  const opened = await service.openWriteStream('h1', '/upload/a.txt');
  assert.equal(opened.error, '');
  const payload = 'hello 世界';
  opened.stream.end(Buffer.from(payload));
  const result = await opened.done;
  assert.equal(result.ok, true);
  assert.equal(result.size, Buffer.byteLength(payload));
  assert.equal(result.error, '');
  assert.equal(sftp.readText('/upload/a.txt'), payload);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ssh.state.released, 1);
  await opened.lease.release();
  assert.equal(ssh.state.released, 1);
});

test('openWriteStream: overwrite=false 拒绝已存在文件', async () => {
  const { service, ssh } = setup({ seed: (fake) => fake.putFile('/upload/a.txt', 'old') });
  const opened = await service.openWriteStream('h1', '/upload/a.txt', { overwrite: false });
  assert.equal(opened.stream, null);
  assert.match(opened.error, /已存在/);
  const result = await opened.done;
  assert.equal(result.ok, false);
  assert.equal(ssh.state.released, 1);
});

test('openWriteStream: 写流失败时 done 返回中文 error', async () => {
  const { service, sftp, ssh } = setup({ seed: (fake) => fake.ensureDir('/upload') });
  const opened = await service.openWriteStream('h1', '/upload/b.txt');
  assert.equal(opened.error, '');
  sftp.writeStreamError = sftpError('FAILURE', 'Failure');
  opened.stream.end(Buffer.from('x'));
  const result = await opened.done;
  assert.equal(result.ok, false);
  assert.match(result.error, /写入文件失败/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ssh.state.released, 1);
});
// @AI-End B9h5N 20261104 DSH

// @AI-Begin D4k7S 20261104 DSH
test('uploadLocal / downloadLocal: 本地文件往返内容一致', async () => {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sftp-test-'));
  try {
    const content = '上传内容 upload\n第二行\n';
    const localUpload = path.join(tempDir, 'upload.txt');
    await fsp.writeFile(localUpload, content, 'utf8');

    const { service, sftp, ssh } = setup({ seed: (fake) => fake.ensureDir('/remote') });

    const uploaded = await service.uploadLocal('h1', localUpload, '/remote/upload.txt');
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.error, '');
    assert.equal(uploaded.bytes, Buffer.byteLength(content));
    assert.equal(uploaded.remotePath, '/remote/upload.txt');
    assert.equal(sftp.readText('/remote/upload.txt'), content);

    const localBack = path.join(tempDir, 'nested', 'back.txt');
    const downloaded = await service.downloadLocal('h1', '/remote/upload.txt', localBack);
    assert.equal(downloaded.ok, true);
    assert.equal(downloaded.error, '');
    assert.equal(downloaded.localPath, localBack);
    assert.equal(await fsp.readFile(localBack, 'utf8'), content);
    assert.equal(downloaded.bytes, Buffer.byteLength(content));

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ssh.state.released, 2);
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test('uploadLocal / downloadLocal: 参数与远端错误路径', async () => {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sftp-test-'));
  try {
    const localFile = path.join(tempDir, 'exists.txt');
    await fsp.writeFile(localFile, 'data', 'utf8');
    const { service } = setup({ seed: (fake) => fake.putFile('/remote/old.txt', 'old') });

    const relativeLocal = await service.uploadLocal('h1', 'relative.txt', '/remote/x.txt');
    assert.match(relativeLocal.error, /本地路径必须是绝对路径/);

    const relativeRemote = await service.uploadLocal('h1', localFile, 'remote/x.txt');
    assert.match(relativeRemote.error, /远端路径必须是绝对路径/);

    const missingLocal = await service.uploadLocal('h1', path.join(tempDir, 'ghost.txt'), '/remote/x.txt');
    assert.match(missingLocal.error, /读取本地文件失败/);

    const refused = await service.uploadLocal('h1', localFile, '/remote/old.txt', { overwrite: false });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /已存在/);

    const refusedLocal = await service.downloadLocal('h1', '/remote/old.txt', localFile, { overwrite: false });
    assert.equal(refusedLocal.ok, false);
    assert.match(refusedLocal.error, /已存在/);

    const missingRemote = await service.downloadLocal('h1', '/remote/ghost.txt', path.join(tempDir, 'out.txt'));
    assert.equal(missingRemote.ok, false);
    assert.match(missingRemote.error, /不存在/);

    const noHost = await service.uploadLocal('', localFile, '/remote/x.txt');
    assert.match(noHost.error, /主机标识/);
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});
// @AI-End D4k7S 20261104 DSH

// @AI-Begin E6m2V 20261104 DSH
test('dispose: 释放仍未关闭的流式 lease', async () => {
  const { service, ssh } = setup({ seed: (fake) => fake.putFile('/files/readme.txt', 'abcdef') });
  const opened = await service.openReadStream('h1', '/files/readme.txt');
  assert.equal(opened.error, '');
  assert.equal(ssh.state.released, 0);
  await service.dispose();
  assert.equal(ssh.state.released, 1);
  await service.dispose();
  assert.equal(ssh.state.released, 1);
  opened.stream.destroy();
});

test('失败走 logger、不写 console', async () => {
  const { service, logs } = setup();
  const result = await service.stat('h1', '/nothing-here');
  assert.equal(result.error !== '', true);
  assert.equal(logs.some(([level, message]) => level === 'warn' && message.includes('[sftp]')), true);
});

test('每次操作结束都关闭 SFTP 通道（避免远端通道泄漏）', async () => {
  const { service, sftp, ssh } = setup({
    seed: (fake) => {
      fake.putFile('/chan/f.txt', 'payload\n');
    },
  });

  await service.list('h1', '/chan');
  assert.equal(sftp.ended, 1);

  await service.readText('h1', '/chan/f.txt');
  assert.equal(sftp.ended, 2);

  const opened = await service.openReadStream('h1', '/chan/f.txt');
  assert.equal(opened.error, '');
  for await (const _chunk of opened.stream) {
    // drain
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sftp.ended, 3);
  assert.equal(ssh.state.released, 3);
});

test('createFileService: 缺少 ssh 管理器属于编程错误', () => {
  assert.throws(() => createFileService({}), /需要 ssh 管理器/);
});
// @AI-End E6m2V 20261104 DSH
