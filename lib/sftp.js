// @AI-Begin A1b2C 20261104 DSH
/**
 * Remote file service for `dsh-ssh-terminal` (SFTP half).
 *
 * Everything here works on one short-lived `lease` per operation: `ssh.acquire`
 * for the streaming interfaces (the caller owns the lease), `ssh.withLease` for
 * the one-shot calls (released even when the remote call fails).
 *
 * Design rules (see CONTRACT.md §5):
 * - Remote paths must be absolute POSIX paths; `..` is left alone (the remote
 *   account's own permissions are the authority, not us).
 * - Failures come back as a Chinese `error` string, never as a throw, so routes
 *   and tools can render them directly. Only programming errors (missing `ssh`)
 *   throw.
 * - Streams hand out a lease whose `release()` is idempotent, and the file
 *   service also releases it when the stream closes/errors — so neither the
 *   route nor the tool has to remember.
 *
 * @module dsh-ssh-terminal/lib/sftp
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
// @AI-End A1b2C 20261104 DSH

// @AI-Begin D3e4F 20261104 DSH
/** Default text-preview byte cap (matches the contract's `maxPreviewBytes`). */
const DEFAULT_PREVIEW_BYTES = 262144;

/** Default directory listing cap (matches the contract's `maxListEntries`). */
const DEFAULT_LIST_ENTRIES = 2000;

/** How many leading bytes are inspected when deciding "is this binary?". */
const SAMPLE_BYTES = 8192;

/** Replacement-character ratio above which a sample counts as "not UTF-8". */
const INVALID_RATIO = 0.02;

/** Transfer chunk size used for the pipeline high-water marks. */
const TRANSFER_CHUNK_BYTES = 65536;

/** Suffix of the temporary file `writeText` renames onto the target. */
const TEMP_SUFFIX = '.dsh-tmp-';

/** Guard against a pathological recursive delete. */
const MAX_DELETE_DEPTH = 64;

/** Largest accepted `limit` for `readText`, so one call cannot return a novel. */
const MAX_LINE_LIMIT = 20000;
// @AI-End D3e4F 20261104 DSH

// @AI-Begin G5h6J 20261104 DSH
/** File-type bits (masked out of `mode`) mapped to `modeText` prefixes. */
const TYPE_CHARS = new Map([
  [0o010000, 'p'],
  [0o020000, 'c'],
  [0o040000, 'd'],
  [0o060000, 'b'],
  [0o100000, '-'],
  [0o120000, 'l'],
  [0o140000, 's'],
]);

/** SFTP status codes (ssh2 `err.code`, numeric) to their canonical names. */
const STATUS_NAMES = new Map([
  [1, 'EOF'],
  [2, 'NO_SUCH_FILE'],
  [3, 'PERMISSION_DENIED'],
  [4, 'FAILURE'],
  [5, 'BAD_MESSAGE'],
  [6, 'NO_CONNECTION'],
  [7, 'CONNECTION_LOST'],
  [8, 'OP_UNSUPPORTED'],
  // OpenSSH extension codes, used by servers that report them verbatim.
  [9, 'INVALID_HANDLE'],
  [10, 'NO_SUCH_PATH'],
  [11, 'FILE_ALREADY_EXISTS'],
  [13, 'WRITE_PROTECT'],
  [14, 'NO_MEDIA'],
  [15, 'NO_SPACE_ON_FILESYSTEM'],
  [16, 'QUOTA_EXCEEDED'],
  [18, 'LOCK_CONFLICT'],
  [19, 'DIR_NOT_EMPTY'],
  [20, 'NOT_A_DIRECTORY'],
  [21, 'INVALID_FILENAME'],
  [22, 'LINK_LOOP'],
]);

/** SFTP status names (or ssh2 status codes) mapped to Chinese explanations. */
const STATUS_TEXT = new Map([
  ['NO_SUCH_FILE', '文件或目录不存在'],
  ['NO_SUCH_PATH', '路径不存在'],
  ['PERMISSION_DENIED', '权限不足'],
  ['WRITE_PROTECT', '远端为只读文件系统'],
  ['FAILURE', '远端操作失败'],
  ['GENERIC_FAILURE', '远端操作失败'],
  ['OP_UNSUPPORTED', '远端不支持该操作'],
  ['NO_CONNECTION', '连接已断开'],
  ['CONNECTION_LOST', '连接已断开'],
  ['SSH_FX_CONNECTION_LOST', '连接已断开'],
  ['INVALID_HANDLE', '远端文件句柄已失效'],
  ['BAD_MESSAGE', '远端返回了无法解析的响应'],
  ['NO_MEDIA', '远端没有可用介质'],
  ['NO_SPACE_ON_FILESYSTEM', '远端磁盘空间不足'],
  ['QUOTA_EXCEEDED', '远端空间配额不足'],
  ['FILE_ALREADY_EXISTS', '目标已存在'],
  ['DIR_NOT_EMPTY', '目录不为空'],
  ['NOT_A_DIRECTORY', '目标不是目录'],
  ['INVALID_FILENAME', '文件名非法'],
  ['LINK_LOOP', '符号链接成环'],
  ['LOCK_CONFLICT', '远端文件被锁定'],
  ['EOF', '远端已结束该请求'],
]);

/** Local `node:fs` error codes to Chinese explanations. */
const LOCAL_ERROR_TEXT = new Map([
  ['ENOENT', '本地文件或目录不存在'],
  ['EACCES', '本地权限不足'],
  ['EPERM', '本地操作不被允许'],
  ['EISDIR', '本地路径是一个目录'],
  ['ENOTDIR', '本地路径的上级不是目录'],
  ['EEXIST', '本地文件已存在'],
  ['ENOSPC', '本地磁盘空间不足'],
  ['EMFILE', '本地打开的文件过多'],
  ['EBUSY', '本地文件被占用'],
]);
// @AI-End G5h6J 20261104 DSH

// @AI-Begin K7m8N 20261104 DSH
/**
 * Normalize a remote path to an absolute POSIX path.
 * Duplicate slashes and a trailing slash are collapsed; `.`/`..` are kept
 * verbatim because the remote filesystem (and its permissions) resolve them.
 * @param value - raw path from a route, tool or caller.
 * @returns the normalized path, or `''` when it is not absolute.
 */
function absoluteRemote(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed === '' || trimmed[0] !== '/') return '';
  const collapsed = trimmed.replace(/\/{2,}/g, '/');
  const stripped = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
  return stripped === '' ? '/' : stripped;
}

/**
 * Parent directory of an absolute remote path (`/` for top level).
 * @param value - normalized absolute remote path.
 * @returns the parent path.
 */
function remoteParent(value) {
  const index = value.lastIndexOf('/');
  if (index <= 0) return '/';
  return value.slice(0, index);
}

/**
 * Last path segment of an absolute remote path.
 * @param value - normalized absolute remote path.
 * @returns the segment name (`/` for the root itself).
 */
function remoteBase(value) {
  const index = value.lastIndexOf('/');
  const name = index < 0 ? value : value.slice(index + 1);
  return name === '' ? '/' : name;
}

/**
 * Append one child name to a directory path.
 * @param dir - normalized absolute directory path.
 * @param name - child name.
 * @returns the child path.
 */
function remoteChild(dir, name) {
  return dir === '/' ? '/' + name : dir + '/' + name;
}

/**
 * Short random tag used to make the `writeText` temporary file unique.
 * @returns eight lowercase hex characters.
 */
function randomTag() {
  return crypto.randomBytes(4).toString('hex');
}
// @AI-End K7m8N 20261104 DSH

// @AI-Begin P9q0R 20261104 DSH
/**
 * Render permission bits as `ls -l` text, e.g. `-rw-r--r--`.
 * @param mode - POSIX mode including the file-type bits, or a non-finite value.
 * @returns the ten-character mode text; `?---------` when unknown.
 */
function modeText(mode) {
  if (!Number.isFinite(mode)) return '?---------';
  const type = TYPE_CHARS.get(mode & 0o170000) ?? '-';
  const masks = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001];
  const letters = ['r', 'w', 'x', 'r', 'w', 'x', 'r', 'w', 'x'];
  const chars = [];
  for (let index = 0; index < masks.length; index += 1) {
    chars.push((mode & masks[index]) === 0 ? '-' : letters[index]);
  }
  // setuid / setgid / sticky reuse the execute column with s/S/t/T.
  if ((mode & 0o4000) !== 0) chars[2] = chars[2] === 'x' ? 's' : 'S';
  if ((mode & 0o2000) !== 0) chars[5] = chars[5] === 'x' ? 's' : 'S';
  if ((mode & 0o1000) !== 0) chars[8] = chars[8] === 'x' ? 't' : 'T';
  return type + chars.join('');
}

/**
 * Map a POSIX mode to the contract's `FileEntry.type`.
 * @param mode - POSIX mode including the file-type bits.
 * @returns `'dir'`, `'link'` or `'file'`.
 */
function entryType(mode) {
  if (Number.isFinite(mode)) {
    const type = mode & 0o170000;
    if (type === 0o040000) return 'dir';
    if (type === 0o120000) return 'link';
  }
  return 'file';
}

/**
 * Whether a mode describes a directory.
 * @param mode - POSIX mode including the file-type bits.
 * @returns true for directories.
 */
function isDirectoryMode(mode) {
  return Number.isFinite(mode) && (mode & 0o170000) === 0o040000;
}

/**
 * Convert an SFTP `mtime` (seconds since epoch, or a Date) to milliseconds.
 * @param value - `stats.mtime` as delivered by ssh2.
 * @returns milliseconds since epoch, `0` when unknown.
 */
function mtimeMilliseconds(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 0 : value.getTime();
  if (!Number.isFinite(value) || value <= 0) return 0;
  // ssh2 hands out seconds; some fakes hand out milliseconds.
  return Math.round(value > 1e12 ? value : value * 1000);
}

/**
 * Size of a stats object as a safe number.
 * @param stats - SFTP stats object.
 * @returns the size in bytes, `0` when unknown.
 */
function statsSize(stats) {
  const size = stats !== null && typeof stats === 'object' ? stats.size : undefined;
  return Number.isFinite(size) && size > 0 ? size : 0;
}

/**
 * Build the contract's `FileEntry` from one `readdir` item or a stats object.
 * @param dirPath - absolute directory the entry lives in (`''` for `stat`).
 * @param source - `{ filename, attrs }` item or a bare stats object.
 * @param fullPath - explicit path for the `stat()` case.
 * @returns the `FileEntry`.
 */
function buildEntry(dirPath, source, fullPath = '') {
  const item = source !== null && typeof source === 'object' ? source : {};
  const attrs = item.attrs !== null && typeof item.attrs === 'object' ? item.attrs : item;
  const name = typeof item.filename === 'string' && item.filename !== ''
    ? item.filename
    : remoteBase(fullPath);
  const mode = Number.isFinite(attrs.mode) ? attrs.mode : Number.NaN;
  return {
    name,
    path: fullPath === '' ? remoteChild(dirPath, name) : fullPath,
    type: entryType(mode),
    size: statsSize(attrs),
    mode: Number.isFinite(mode) ? mode : 0,
    modeText: modeText(mode),
    mtime: mtimeMilliseconds(attrs.mtime),
    uid: Number.isFinite(attrs.uid) ? attrs.uid : 0,
    gid: Number.isFinite(attrs.gid) ? attrs.gid : 0,
  };
}
// @AI-End P9q0R 20261104 DSH

// @AI-Begin S1t2U 20261104 DSH
/**
 * Turn any thrown value into a Chinese, actionable error string.
 * @param error - thrown value (usually an ssh2 SFTP error).
 * @param fallback - Chinese text used when nothing better is known.
 * @returns the Chinese error text.
 */
function remoteErrorText(error, fallback = '远端操作失败') {
  if (error === null || error === undefined) return fallback;
  if (typeof error === 'string') return error === '' ? fallback : error;
  const mapped = STATUS_TEXT.get(statusName(error.code));
  const message = typeof error.message === 'string' ? error.message.trim() : '';
  if (mapped !== undefined) {
    return message === '' || message === mapped ? mapped : mapped + '（' + message + '）';
  }
  if (message === '') return fallback;
  return fallback + '：' + message;
}

/**
 * Canonical name of one SFTP status. ssh2 sets `err.code` to the numeric
 * `STATUS_CODE` value, while hand-written and fake errors use the name.
 * @param code - `err.code` from an SFTP failure.
 * @returns the status name, `''` when it is not a known status.
 */
function statusName(code) {
  if (typeof code === 'number') return STATUS_NAMES.get(code) ?? '';
  if (typeof code === 'string') return code;
  return '';
}

/**
 * Whether an error carries one specific SFTP status.
 * @param error - thrown value from an SFTP call.
 * @param name - status name such as `NO_SUCH_FILE`.
 * @returns true when the status matches.
 */
function isStatus(error, name) {
  return error !== null && typeof error === 'object' && statusName(error.code) === name;
}

/**
 * Turn a `node:fs` failure into Chinese text (local side of upload/download).
 * @param error - thrown value from `node:fs`.
 * @param fallback - Chinese text used when nothing better is known.
 * @returns the Chinese error text.
 */
function localErrorText(error, fallback = '本地文件操作失败') {
  if (error === null || error === undefined) return fallback;
  const code = typeof error.code === 'string' ? error.code : '';
  const mapped = LOCAL_ERROR_TEXT.get(code);
  if (mapped !== undefined) return mapped + '（' + code + '）';
  const message = typeof error.message === 'string' ? error.message.trim() : '';
  return message === '' ? fallback : fallback + '：' + message;
}
// @AI-End S1t2U 20261104 DSH

// @AI-Begin V3w4X 20261104 DSH
/**
 * Decide whether a byte buffer looks like text.
 * A NUL byte always means binary; otherwise the sample is decoded as UTF-8 and
 * too many U+FFFD replacements mean "not UTF-8" (a GBK file, a compressed file).
 * The ratio tolerance keeps one stray byte in a large text file previewable.
 * @param buffer - leading bytes of the file (at most `SAMPLE_BYTES`).
 * @returns true when the content should be treated as binary.
 */
function looksBinary(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  if (buffer.subarray(0, SAMPLE_BYTES).includes(0)) return true;
  const text = buffer.subarray(0, SAMPLE_BYTES).toString('utf8');
  let replacement = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 0xfffd) replacement += 1;
  }
  const allowed = Math.max(2, Math.floor(text.length * INVALID_RATIO));
  return replacement > allowed;
}

/**
 * Drop a trailing, incomplete UTF-8 sequence so a byte-truncated preview does
 * not end in a replacement character.
 * @param buffer - possibly byte-truncated content.
 * @returns the buffer without the dangling partial character.
 */
function trimIncompleteTail(buffer) {
  const length = buffer.length;
  if (length === 0) return buffer;
  let index = length - 1;
  let continuation = 0;
  while (index >= 0 && continuation < 3 && (buffer[index] & 0xc0) === 0x80) {
    index -= 1;
    continuation += 1;
  }
  if (index < 0) return buffer;
  const lead = buffer[index];
  let needed = 0;
  if (lead < 0x80) return buffer;
  else if ((lead & 0xe0) === 0xc0) needed = 2;
  else if ((lead & 0xf0) === 0xe0) needed = 3;
  else if ((lead & 0xf8) === 0xf0) needed = 4;
  else return buffer;
  return length - index >= needed ? buffer : buffer.subarray(0, index);
}

/**
 * Split text into lines the way an editor does (no phantom last empty line).
 * @param text - decoded text.
 * @returns the line array.
 */
function splitLines(text) {
  if (text === '') return [];
  const normalized = text.indexOf('\r') >= 0 ? text.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : text;
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed === '' ? [''] : trimmed.split('\n');
}

/**
 * Clamp an integer option into a positive range.
 * @param value - candidate value.
 * @param fallback - value used when the candidate is not a positive integer.
 * @param max - optional upper bound.
 * @returns the usable integer.
 */
function positiveInteger(value, fallback, max = 0) {
  const number = Number.isInteger(value) && value > 0 ? value : fallback;
  return max > 0 ? Math.min(number, max) : number;
}
// @AI-End V3w4X 20261104 DSH

// @AI-Begin Y5z6A 20261104 DSH
/**
 * Call one callback-style SFTP method as a promise.
 * @param sftp - SFTP wrapper from a lease.
 * @param method - method name.
 * @param args - arguments excluding the callback.
 * @returns the method result.
 */
function callSftp(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    const target = sftp !== null && typeof sftp === 'object' ? sftp[method] : undefined;
    if (typeof target !== 'function') {
      reject(Object.assign(new Error('远端 SFTP 不支持 ' + method + ' 操作'), { code: 'OP_UNSUPPORTED' }));
      return;
    }
    try {
      target.call(sftp, ...args, (error, result) => {
        if (error) reject(error);
        else resolve(result);
      });
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * Read attributes, preferring `lstat` so symlinks are reported as links.
 * @param sftp - SFTP wrapper from a lease.
 * @param target - absolute remote path.
 * @param options - `{ followLinks }` to stat the link target instead.
 * @returns the stats object.
 */
async function readStats(sftp, target, options = {}) {
  const follow = options.followLinks === true;
  if (follow || typeof sftp.lstat !== 'function') return callSftp(sftp, 'stat', target);
  try {
    return await callSftp(sftp, 'lstat', target);
  } catch (error) {
    // A few servers answer OP_UNSUPPORTED for lstat; plain stat still works.
    if (isStatus(error, 'OP_UNSUPPORTED')) {
      return callSftp(sftp, 'stat', target);
    }
    throw error;
  }
}

/**
 * Close one SFTP channel. ssh2's `SFTP.end()` is idempotent and a fake may not
 * implement it at all, so the call is optional and never throws.
 * @param sftp - SFTP wrapper opened on a lease.
 */
function closeChannel(sftp) {
  if (sftp === null || typeof sftp !== 'object') return;
  const end = sftp.end;
  if (typeof end !== 'function') return;
  try {
    end.call(sftp);
  } catch {
    // Already closed, or the transport is gone.
  }
}

/**
 * Move `from` onto `to`, replacing an existing `to`.
 *
 * Plain SFTPv3 `rename` refuses to replace an existing destination on OpenSSH
 * (`FAILURE`), which would make "overwrite a file in place" always fail. Order:
 * `rename`, then the OpenSSH `posix-rename` extension (a real rename(3), atomic
 * and preferred), and only as a last resort `unlink` + `rename` (not atomic, but
 * the new payload is already safely on the server).
 * @param sftp - SFTP wrapper from a lease.
 * @param from - absolute temporary path.
 * @param to - absolute destination path.
 * @returns a promise resolved once the destination holds the new content.
 */
async function replaceRemote(sftp, from, to) {
  try {
    await callSftp(sftp, 'rename', from, to);
    return;
  } catch (error) {
    if (!isStatus(error, 'FAILURE') && !isStatus(error, 'FILE_ALREADY_EXISTS')) throw error;
  }
  // Only fall through when the destination really exists; a rename that failed
  // for any other reason must not delete anything.
  let exists = false;
  try {
    await readStats(sftp, to, { followLinks: false });
    exists = true;
  } catch (error) {
    if (!isStatus(error, 'NO_SUCH_FILE')) throw error;
  }
  if (!exists) {
    throw Object.assign(new Error('rename 失败且目标不存在（' + to + '）'), { code: 'FAILURE' });
  }
  if (typeof sftp.ext_openssh_rename === 'function') {
    try {
      await callSftp(sftp, 'ext_openssh_rename', from, to);
      return;
    } catch {
      // Server advertises the extension but rejected it; use the slow path.
    }
  }
  try {
    await callSftp(sftp, 'unlink', to);
  } catch (error) {
    if (!isStatus(error, 'NO_SUCH_FILE')) throw error;
  }
  await callSftp(sftp, 'rename', from, to);
}

/**
 * Read at most `length` leading bytes of a remote file through a read stream.
 * @param sftp - SFTP wrapper from a lease.
 * @param target - absolute remote path.
 * @param length - byte budget (at least 1).
 * @returns the collected bytes.
 */
function readHead(sftp, target, length) {
  return new Promise((resolve, reject) => {
    const stream = sftp.createReadStream(target, { start: 0, end: Math.max(0, length - 1) });
    const chunks = [];
    let settled = false;
    stream.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    stream.once('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    stream.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}
// @AI-End Y5z6A 20261104 DSH

// @AI-Begin B7c8D 20261104 DSH
/**
 * Make a lease's `release()` idempotent and rebuild it without relying on any
 * prototype, so handing it to a caller cannot double-decrement the connection
 * refcount. The `sftp()` cache inside the original lease is preserved because
 * every call is forwarded.
 * @param rawLease - lease from `ssh.acquire`.
 * @returns a guarded lease exposing `hostId`, `connection`, `sftp()`, `release()`.
 */
function guardLease(rawLease) {
  let released = false;
  const release = () => {
    if (released) return Promise.resolve();
    released = true;
    try {
      const result = rawLease.release();
      return result !== null && result !== undefined && typeof result.then === 'function'
        ? result.then(() => undefined, () => undefined)
        : Promise.resolve();
    } catch {
      return Promise.resolve();
    }
  };
  return {
    hostId: rawLease.hostId,
    connection: rawLease.connection,
    sftp: (timeoutMs) => (timeoutMs === undefined ? rawLease.sftp() : rawLease.sftp(timeoutMs)),
    release,
  };
}
// @AI-End B7c8D 20261104 DSH

// @AI-Begin E9f0G 20261104 DSH
/**
 * Create the SFTP file service.
 * @param options - `{ ssh, logger, maxPreviewBytes, maxListEntries }`; `ssh` is the
 *   `createSshManager` instance from `lib/ssh.js` and is required.
 * @returns the `FileService` described in CONTRACT.md §5.
 */
export function createFileService(options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const ssh = settings.ssh;
  if (ssh === null || typeof ssh !== 'object' || typeof ssh.withLease !== 'function' || typeof ssh.acquire !== 'function') {
    throw new TypeError('createFileService 需要 ssh 管理器（需提供 acquire / withLease）');
  }
  const logger = settings.logger !== null && typeof settings.logger === 'object' ? settings.logger : null;
  const maxPreviewBytes = positiveInteger(settings.maxPreviewBytes, DEFAULT_PREVIEW_BYTES);
  const maxListEntries = positiveInteger(settings.maxListEntries, DEFAULT_LIST_ENTRIES);

  /** Leases handed to a caller for a stream; `dispose()` force-releases them. */
  const openLeases = new Set();

  /** SFTP channel opened per stream lease, closed when that lease is released. */
  const leaseChannels = new Map();

  /**
   * Write one diagnostic line through the plugin logger (never console).
   * @param level - `info` | `warn` | `error`.
   * @param message - text without secret material.
   */
  function log(level, message) {
    const method = logger === null ? undefined : logger[level];
    if (typeof method !== 'function') return;
    try {
      method.call(logger, '[sftp] ' + message);
    } catch {
      // A broken logger must never break a file operation.
    }
  }

  /**
   * Validate a host id before touching `ssh`.
   * @param hostId - caller-provided host identifier.
   * @returns `''` when usable, otherwise a Chinese error.
   */
  function hostProblem(hostId) {
    if (typeof hostId === 'string' && hostId.trim() !== '') return '';
    return '缺少主机标识（hostId），请先在主机列表里选择一台主机';
  }

  /**
   * Run one operation inside `ssh.withLease` and fold throws into an outcome.
   * @param hostId - host to borrow a connection from.
   * @param action - Chinese verb used in the logged diagnostics.
   * @param fn - receives the ready SFTP wrapper.
   * @returns `{ ok: true, value }` or `{ ok: false, error }`.
   */
  async function runSftp(hostId, action, fn) {
    const problem = hostProblem(hostId);
    if (problem !== '') return { ok: false, error: problem };
    try {
      const value = await ssh.withLease(hostId, async (lease) => {
        // Raw lease from `withLease`: the channel is closed in the `finally`
        // below, so it must not be registered in `leaseChannels`.
        const sftp = await lease.sftp();
        if (sftp === null || typeof sftp !== 'object') {
          throw Object.assign(new Error('远端没有返回 SFTP 通道'), { code: 'NO_CONNECTION' });
        }
        try {
          return await fn(sftp);
        } finally {
          // The lease for a one-shot call dies right after this block, so its
          // SFTP channel has to go with it (one channel per lease, ssh2 does
          // not close it for us).
          closeChannel(sftp);
        }
      });
      return { ok: true, value };
    } catch (error) {
      const text = remoteErrorText(error);
      log('warn', action + '失败（' + hostId + '）：' + text);
      return { ok: false, error: text };
    }
  }

  /**
   * Borrow a lease for a streaming interface and remember it for `dispose()`.
   * @param hostId - host to borrow from.
   * @returns the guarded lease.
   */
  async function acquireLease(hostId) {
    const raw = await ssh.acquire(hostId);
    if (raw === null || typeof raw !== 'object' || typeof raw.release !== 'function') {
      throw Object.assign(new Error('连接池没有返回可用的连接租约'), { code: 'NO_CONNECTION' });
    }
    const lease = guardLease(raw);
    const release = lease.release;
    lease.release = () => {
      openLeases.delete(lease);
      const channel = leaseChannels.get(lease);
      if (channel !== undefined) {
        leaseChannels.delete(lease);
        closeChannel(channel);
      }
      return release();
    };
    openLeases.add(lease);
    return lease;
  }

  /**
   * Open (and remember) the SFTP channel of a stream lease.
   * @param lease - guarded lease from `acquireLease`.
   * @returns the SFTP wrapper.
   */
  async function leaseSftp(lease) {
    const sftp = await lease.sftp();
    if (sftp !== null && typeof sftp === 'object') leaseChannels.set(lease, sftp);
    return sftp;
  }
  // @AI-End E9f0G 20261104 DSH

  // @AI-Begin H1i2J 20261104 DSH
  /**
   * List one remote directory (directories first, then links, then files).
   * @param hostId - host id or name accepted by the SshManager.
   * @param dir - absolute remote directory.
   * @returns `{ path, parent, entries, truncated, total, error }`.
   */
  async function list(hostId, dir) {
    const target = absoluteRemote(dir);
    if (target === '') {
      return {
        path: typeof dir === 'string' ? dir : '',
        parent: '',
        entries: [],
        truncated: false,
        total: 0,
        error: '路径必须是绝对路径',
      };
    }
    const outcome = await runSftp(hostId, '列目录', async (sftp) => {
      const raw = await callSftp(sftp, 'readdir', target);
      const items = Array.isArray(raw) ? raw : [];
      const entries = [];
      for (const item of items) {
        const name = item !== null && typeof item === 'object' ? item.filename : undefined;
        if (typeof name !== 'string' || name === '' || name === '.' || name === '..') continue;
        entries.push(buildEntry(target, item));
      }
      entries.sort(compareEntries);
      return entries;
    });
    if (!outcome.ok) {
      return { path: target, parent: remoteParent(target), entries: [], truncated: false, total: 0, error: '列目录失败：' + outcome.error };
    }
    const all = outcome.value;
    const truncated = all.length > maxListEntries;
    return {
      path: target,
      parent: remoteParent(target),
      entries: truncated ? all.slice(0, maxListEntries) : all,
      truncated,
      total: all.length,
      error: '',
    };
  }

  /**
   * Order directory entries: directories, then links, then files, by name.
   * @param left - first entry.
   * @param right - second entry.
   * @returns the sort comparison.
   */
  function compareEntries(left, right) {
    const rank = (entry) => (entry.type === 'dir' ? 0 : entry.type === 'link' ? 1 : 2);
    const delta = rank(left) - rank(right);
    if (delta !== 0) return delta;
    return left.name.localeCompare(right.name, 'zh', { numeric: true, sensitivity: 'base' });
  }
  // @AI-End H1i2J 20261104 DSH

  // @AI-Begin K3l4M 20261104 DSH
  /**
   * Read attributes of one path (symlinks reported as links).
   * @param hostId - host id or name.
   * @param remotePath - absolute remote path.
   * @returns a `FileEntry`, or `{ error }`.
   */
  async function stat(hostId, remotePath) {
    const target = absoluteRemote(remotePath);
    if (target === '') return { error: '路径必须是绝对路径' };
    const outcome = await runSftp(hostId, '读取文件信息', async (sftp) => {
      const stats = await readStats(sftp, target);
      return buildEntry(remoteParent(target), stats, target);
    });
    if (!outcome.ok) return { error: '读取文件信息失败：' + outcome.error };
    return outcome.value;
  }
  // @AI-End K3l4M 20261104 DSH

  // @AI-Begin N5o6P 20261104 DSH
  /**
   * Text preview with binary detection and line windowing.
   * CONTRACT §5: line numbers start at 1 and `offset` is the first line number,
   * so `offset = 1` is the first line and `offset <= 0`/undefined means 1.
   * The returned window is `[offset, offset + limit - 1]`; page with
   * `offset += limit`.
   * @param hostId - host id or name.
   * @param remotePath - absolute remote path.
   * @param options - `{ offset, limit, maxBytes }`.
   * @returns the contract's preview object, with a Chinese `error` on failure.
   */
  async function readText(hostId, remotePath, options = {}) {
    const opts = options !== null && typeof options === 'object' ? options : {};
    const target = absoluteRemote(remotePath);
    const offset = Number.isInteger(opts.offset) && opts.offset > 1 ? opts.offset : 1;
    const limit = positiveInteger(opts.limit, 2000, MAX_LINE_LIMIT);
    const byteCap = positiveInteger(opts.maxBytes, maxPreviewBytes, maxPreviewBytes);
    if (target === '') {
      return {
        path: typeof remotePath === 'string' ? remotePath : '',
        size: 0,
        modeText: '?---------',
        mtime: 0,
        binary: false,
        encoding: 'utf-8',
        offset,
        limit,
        totalLines: null,
        text: '',
        truncated: false,
        error: '路径必须是绝对路径',
      };
    }
    const outcome = await runSftp(hostId, '读取文件', async (sftp) => {
      const stats = await readStats(sftp, target, { followLinks: true });
      const size = statsSize(stats);
      const byteTruncated = size > byteCap;
      const buffer = byteTruncated ? await readHead(sftp, target, byteCap) : await callSftp(sftp, 'readFile', target);
      const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? '', 'utf8');
      const binary = looksBinary(bytes);
      const statsMode = stats !== null && stats !== undefined && Number.isFinite(stats.mode) ? stats.mode : Number.NaN;
      let text = '';
      let totalLines = null;
      let truncated = byteTruncated;
      if (!binary) {
        text = trimIncompleteTail(bytes).toString('utf8');
        const lines = splitLines(text);
        const start = offset - 1;
        if (!byteTruncated) totalLines = lines.length;
        truncated = byteTruncated || lines.length > start + limit;
        text = lines.slice(start, start + limit).join('\n');
      }
      return {
        path: target,
        size,
        modeText: modeText(statsMode),
        mtime: mtimeMilliseconds(stats === null || stats === undefined ? undefined : stats.mtime),
        binary,
        encoding: binary ? 'binary' : 'utf-8',
        offset,
        limit,
        totalLines,
        text,
        truncated,
        error: '',
      };
    });
    if (!outcome.ok) {
      return {
        path: target,
        size: 0,
        modeText: '?---------',
        mtime: 0,
        binary: false,
        encoding: 'utf-8',
        offset,
        limit,
        totalLines: null,
        text: '',
        truncated: false,
        error: '读取文件失败：' + outcome.error,
      };
    }
    return outcome.value;
  }
  // @AI-End N5o6P 20261104 DSH

  // @AI-Begin Q7r8S 20261104 DSH
  /**
   * Overwrite a remote file with UTF-8 text, as atomically as SFTP allows:
   * the payload goes to `<path>.dsh-tmp-<rand>` and is then renamed onto the
   * target (same directory, so the rename stays on one filesystem).
   * @param hostId - host id or name.
   * @param remotePath - absolute remote path.
   * @param text - new file content.
   * @returns `{ ok, path, size, error }`.
   */
  async function writeText(hostId, remotePath, text) {
    const target = absoluteRemote(remotePath);
    if (target === '') {
      return { ok: false, path: typeof remotePath === 'string' ? remotePath : '', size: 0, error: '路径必须是绝对路径' };
    }
    if (typeof text !== 'string') {
      return { ok: false, path: target, size: 0, error: '写入内容必须是字符串' };
    }
    const payload = Buffer.from(text, 'utf8');
    const outcome = await runSftp(hostId, '写入文件', async (sftp) => {
      const temporary = target + TEMP_SUFFIX + randomTag();
      await callSftp(sftp, 'writeFile', temporary, payload);
      try {
        await callSftp(sftp, 'rename', temporary, target);
      } catch (error) {
        // Never leave a stray temporary file behind a failed rename.
        try {
          await callSftp(sftp, 'unlink', temporary);
        } catch {
          log('warn', '清理临时文件失败：' + temporary);
        }
        throw error;
      }
      return payload.length;
    });
    if (!outcome.ok) return { ok: false, path: target, size: 0, error: '写入文件失败：' + outcome.error };
    return { ok: true, path: target, size: outcome.value, error: '' };
  }
  // @AI-End Q7r8S 20261104 DSH

  // @AI-Begin T9u0V 20261104 DSH
  /**
   * Create one remote directory (no recursive mkdir; the caller decides).
   * @param hostId - host id or name.
   * @param remotePath - absolute remote path.
   * @returns `{ ok, error }`.
   */
  async function mkdir(hostId, remotePath) {
    const target = absoluteRemote(remotePath);
    if (target === '') return { ok: false, error: '路径必须是绝对路径' };
    const outcome = await runSftp(hostId, '创建目录', (sftp) => callSftp(sftp, 'mkdir', target));
    if (!outcome.ok) return { ok: false, error: '创建目录失败：' + outcome.error };
    return { ok: true, error: '' };
  }

  /**
   * Delete a file, a link, or a directory tree. SFTP `rmdir` is not recursive,
   * so the walk happens here: readdir, recurse, then rmdir each directory.
   * @param hostId - host id or name.
   * @param remotePath - absolute remote path.
   * @param options - `{ recursive }`; a non-empty directory needs `recursive`.
   * @returns `{ ok, removed, error }` with `removed` counting files + directories.
   */
  async function remove(hostId, remotePath, options = {}) {
    const target = absoluteRemote(remotePath);
    if (target === '') return { ok: false, removed: 0, error: '路径必须是绝对路径' };
    if (target === '/') return { ok: false, removed: 0, error: '不能删除远端根目录' };
    const recursive = options !== null && typeof options === 'object' && options.recursive === true;
    const outcome = await runSftp(hostId, '删除', (sftp) => removePath(sftp, target, recursive, 0));
    if (!outcome.ok) return { ok: false, removed: 0, error: '删除失败：' + outcome.error };
    return { ok: true, removed: outcome.value, error: '' };
  }

  /**
   * Recursive delete worker; symlinks are unlinked, never followed.
   * @param sftp - SFTP wrapper from the current lease.
   * @param target - absolute remote path.
   * @param recursive - whether a non-empty directory may be entered.
   * @param depth - current recursion depth.
   * @returns how many entries were removed (files + directories).
   */
  async function removePath(sftp, target, recursive, depth) {
    if (depth > MAX_DELETE_DEPTH) {
      throw Object.assign(new Error('目录层级过深（超过 ' + MAX_DELETE_DEPTH + ' 层），已停止递归'), { code: 'DSH_TOO_DEEP' });
    }
    const stats = await readStats(sftp, target);
    if (!isDirectoryMode(stats === null || stats === undefined ? undefined : stats.mode)) {
      await callSftp(sftp, 'unlink', target);
      return 1;
    }
    const raw = await callSftp(sftp, 'readdir', target);
    const names = (Array.isArray(raw) ? raw : [])
      .map((item) => (item !== null && typeof item === 'object' ? item.filename : undefined))
      .filter((name) => typeof name === 'string' && name !== '' && name !== '.' && name !== '..');
    if (names.length > 0 && !recursive) {
      throw Object.assign(new Error('目录不为空（' + target + '），需要递归删除（recursive: true）'), { code: 'DSH_DIR_NOT_EMPTY' });
    }
    let removed = 0;
    for (const name of names) {
      removed += await removePath(sftp, remoteChild(target, name), true, depth + 1);
    }
    await callSftp(sftp, 'rmdir', target);
    return removed + 1;
  }
  // @AI-End T9u0V 20261104 DSH

  // @AI-Begin W1x2Y 20261104 DSH
  /**
   * Rename/move one remote path.
   * @param hostId - host id or name.
   * @param from - absolute source path.
   * @param to - absolute destination path.
   * @returns `{ ok, error }`.
   */
  async function rename(hostId, from, to) {
    const source = absoluteRemote(from);
    const destination = absoluteRemote(to);
    if (source === '' || destination === '') return { ok: false, error: '路径必须是绝对路径' };
    const outcome = await runSftp(hostId, '重命名', (sftp) => callSftp(sftp, 'rename', source, destination));
    if (!outcome.ok) return { ok: false, error: '重命名失败：' + outcome.error };
    return { ok: true, error: '' };
  }
  // @AI-End W1x2Y 20261104 DSH

  // @AI-Begin Z3a4B 20261104 DSH
  /**
   * Open a remote file for HTTP download.
   * The returned lease is released automatically on stream `close`/`error`;
   * `release()` on it is idempotent, so the route may also call it by hand.
   * @param hostId - host id or name.
   * @param remotePath - absolute remote path.
   * @returns `{ lease, stream, size, modeText, mtime, error }`.
   */
  async function openReadStream(hostId, remotePath) {
    const failed = (error) => ({ lease: null, stream: null, size: 0, modeText: '?---------', mtime: 0, error });
    const target = absoluteRemote(remotePath);
    if (target === '') return failed('路径必须是绝对路径');
    const problem = hostProblem(hostId);
    if (problem !== '') return failed(problem);
    let lease = null;
    try {
      lease = await acquireLease(hostId);
      const sftp = await leaseSftp(lease);
      const stats = await readStats(sftp, target, { followLinks: true });
      if (isDirectoryMode(stats === null || stats === undefined ? undefined : stats.mode)) {
        await lease.release();
        return failed('目标是一个目录，无法作为文件下载：' + target);
      }
      const stream = sftp.createReadStream(target);
      if (stream === null || typeof stream !== 'object') throw new Error('无法创建远端读取流');
      const releaseOnce = () => {
        void lease.release();
      };
      stream.once('close', releaseOnce);
      stream.once('error', releaseOnce);
      const statsMode = Number.isFinite(stats === null || stats === undefined ? undefined : stats.mode) ? stats.mode : Number.NaN;
      return {
        lease,
        stream,
        size: statsSize(stats),
        modeText: modeText(statsMode),
        mtime: mtimeMilliseconds(stats === null || stats === undefined ? undefined : stats.mtime),
        error: '',
      };
    } catch (error) {
      const text = remoteErrorText(error);
      log('warn', '打开下载流出错（' + hostId + '）：' + text);
      if (lease !== null) await lease.release();
      return failed('读取文件失败：' + text);
    }
  }
  // @AI-End Z3a4B 20261104 DSH

  // @AI-Begin C5d6E 20261104 DSH
  /**
   * Open a remote file for HTTP upload.
   * `done` resolves exactly once — on the stream finishing (or failing) — and
   * carries the number of bytes written; the lease is released at that point.
   * @param hostId - host id or name.
   * @param remotePath - absolute remote path.
   * @param options - `{ overwrite }`; `overwrite: false` refuses an existing file.
   * @returns `{ lease, stream, done, error }`.
   */
  async function openWriteStream(hostId, remotePath, options = {}) {
    const failed = (error) => ({
      lease: null,
      stream: null,
      done: Promise.resolve({ ok: false, size: 0, error }),
      error,
    });
    const target = absoluteRemote(remotePath);
    if (target === '') return failed('路径必须是绝对路径');
    const problem = hostProblem(hostId);
    if (problem !== '') return failed(problem);
    const overwrite = options === null || typeof options !== 'object' ? true : options.overwrite !== false;
    let lease = null;
    try {
      lease = await acquireLease(hostId);
      const sftp = await leaseSftp(lease);
      if (!overwrite) {
        let exists = false;
        try {
          await readStats(sftp, target, { followLinks: true });
          exists = true;
        } catch (error) {
          if (!isStatus(error, 'NO_SUCH_FILE')) throw error;
        }
        if (exists) {
          await lease.release();
          return failed('目标文件已存在（' + target + '），如需覆盖请设置 overwrite: true');
        }
      }
      const stream = sftp.createWriteStream(target);
      if (stream === null || typeof stream !== 'object') throw new Error('无法创建远端写入流');
      let bytes = 0;
      const write = stream.write.bind(stream);
      stream.write = (chunk, encoding, callback) => {
        if (Buffer.isBuffer(chunk)) bytes += chunk.length;
        else if (chunk !== null && chunk !== undefined) bytes += Buffer.byteLength(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
        return write(chunk, encoding, callback);
      };
      let settled = false;
      let failure = '';
      let resolveDone = () => {};
      const done = new Promise((resolve) => {
        resolveDone = resolve;
      });
      // ssh2 tracks `bytesWritten` itself; fall back to our own counter (which
      // sees every `stream.write()` a `pipe()` makes) when it is missing.
      const reportedBytes = () => (Number.isFinite(stream.bytesWritten) && stream.bytesWritten > 0 ? stream.bytesWritten : bytes);
      const settle = (result) => {
        if (settled) return;
        settled = true;
        const release = (finalSize) => {
          void lease.release();
          resolveDone({ ok: result.ok, size: finalSize, error: result.error });
        };
        if (!result.ok) {
          release(result.size);
          return;
        }
        // The authoritative size is the file the server just closed; one extra
        // stat is cheaper than trusting a byte counter across chunk encodings.
        readStats(sftp, target, { followLinks: true }).then(
          (stats) => release(statsSize(stats) || result.size),
          () => release(result.size),
        );
      };
      // ssh2 emits `close` on a clean close and `error` on a failed write; keep
      // track of a failure so a late `close` cannot report success.
      stream.on('error', (error) => {
        failure = '写入文件失败：' + remoteErrorText(error);
        log('warn', '上传流出错（' + hostId + '）：' + failure);
        settle({ ok: false, size: reportedBytes(), error: failure });
      });
      stream.once('close', () => {
        if (failure !== '') {
          settle({ ok: false, size: reportedBytes(), error: failure });
          return;
        }
        settle({ ok: true, size: reportedBytes(), error: '' });
      });

      return { lease, stream, done, error: '' };
    } catch (error) {
      const text = remoteErrorText(error);
      log('warn', '打开上传流出错（' + hostId + '）：' + text);
      if (lease !== null) await lease.release();
      return failed('写入文件失败：' + text);
    }
  }
  // @AI-End C5d6E 20261104 DSH

  // @AI-Begin F7g8H 20261104 DSH
  /**
   * Check whether a path already exists remotely.
   * @param sftp - SFTP wrapper from the current lease.
   * @param target - absolute remote path.
   * @returns true when `stat` succeeds.
   */
  async function remoteExists(sftp, target) {
    try {
      await readStats(sftp, target, { followLinks: true });
      return true;
    } catch (error) {
      if (isStatus(error, 'NO_SUCH_FILE')) return false;
      throw error;
    }
  }

  /**
   * Validate a local filesystem path.
   * @param value - raw local path.
   * @returns the resolved absolute path, or `''` when it is not absolute.
   */
  function absoluteLocal(value) {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (trimmed === '' || !path.isAbsolute(trimmed)) return '';
    return path.resolve(trimmed);
  }
  // @AI-End F7g8H 20261104 DSH

  // @AI-Begin I9j0K 20261104 DSH
  /**
   * Upload one local file to the remote host in 64KB chunks.
   * @param hostId - host id or name.
   * @param localPath - absolute local file path.
   * @param remotePath - absolute remote file path.
   * @param options - `{ overwrite }`.
   * @returns `{ ok, bytes, remotePath, error }`.
   */
  async function uploadLocal(hostId, localPath, remotePath, options = {}) {
    const target = absoluteRemote(remotePath);
    if (target === '') {
      return { ok: false, bytes: 0, remotePath: typeof remotePath === 'string' ? remotePath : '', error: '远端路径必须是绝对路径' };
    }
    const local = absoluteLocal(localPath);
    if (local === '') return { ok: false, bytes: 0, remotePath: target, error: '本地路径必须是绝对路径' };
    const overwrite = options === null || typeof options !== 'object' ? true : options.overwrite !== false;
    const problem = hostProblem(hostId);
    if (problem !== '') return { ok: false, bytes: 0, remotePath: target, error: problem };
    let localStats;
    try {
      localStats = await fsp.stat(local);
    } catch (error) {
      return { ok: false, bytes: 0, remotePath: target, error: '读取本地文件失败：' + localErrorText(error) };
    }
    if (!localStats.isFile()) {
      return { ok: false, bytes: 0, remotePath: target, error: '本地路径不是普通文件：' + local };
    }
    let lease = null;
    try {
      lease = await acquireLease(hostId);
      const sftp = await leaseSftp(lease);
      if (!overwrite && await remoteExists(sftp, target)) {
        return { ok: false, bytes: 0, remotePath: target, error: '远端文件已存在（' + target + '），如需覆盖请设置 overwrite: true' };
      }
      const source = fs.createReadStream(local, { highWaterMark: TRANSFER_CHUNK_BYTES });
      const sink = sftp.createWriteStream(target);
      if (sink === null || typeof sink !== 'object') throw new Error('无法创建远端写入流');
      await pipeline(source, sink);
      return { ok: true, bytes: localStats.size, remotePath: target, error: '' };
    } catch (error) {
      const text = remoteErrorText(error);
      log('warn', '上传失败（' + hostId + ' ' + local + ' -> ' + target + '）：' + text);
      return { ok: false, bytes: 0, remotePath: target, error: '上传失败：' + text };
    } finally {
      if (lease !== null) await lease.release();
    }
  }
  // @AI-End I9j0K 20261104 DSH

  // @AI-Begin L1m2N 20261104 DSH
  /**
   * Download one remote file to the local filesystem in 64KB chunks.
   * @param hostId - host id or name.
   * @param remotePath - absolute remote file path.
   * @param localPath - absolute local file path (missing parents are created).
   * @param options - `{ overwrite }`.
   * @returns `{ ok, bytes, localPath, error }`.
   */
  async function downloadLocal(hostId, remotePath, localPath, options = {}) {
    const target = absoluteRemote(remotePath);
    const local = absoluteLocal(localPath);
    if (local === '') {
      return { ok: false, bytes: 0, localPath: typeof localPath === 'string' ? localPath : '', error: '本地路径必须是绝对路径' };
    }
    if (target === '') return { ok: false, bytes: 0, localPath: local, error: '远端路径必须是绝对路径' };
    const overwrite = options === null || typeof options !== 'object' ? true : options.overwrite !== false;
    const problem = hostProblem(hostId);
    if (problem !== '') return { ok: false, bytes: 0, localPath: local, error: problem };
    if (!overwrite) {
      try {
        await fsp.stat(local);
        return { ok: false, bytes: 0, localPath: local, error: '本地文件已存在（' + local + '），如需覆盖请设置 overwrite: true' };
      } catch (error) {
        if (error === null || typeof error !== 'object' || error.code !== 'ENOENT') {
          return { ok: false, bytes: 0, localPath: local, error: '检查本地文件失败：' + localErrorText(error) };
        }
      }
    }
    let lease = null;
    try {
      await fsp.mkdir(path.dirname(local), { recursive: true });
      lease = await acquireLease(hostId);
      const sftp = await leaseSftp(lease);
      const stats = await readStats(sftp, target, { followLinks: true });
      if (isDirectoryMode(stats === null || stats === undefined ? undefined : stats.mode)) {
        return { ok: false, bytes: 0, localPath: local, error: '远端路径是一个目录，无法下载：' + target };
      }
      const source = sftp.createReadStream(target);
      if (source === null || typeof source !== 'object') throw new Error('无法创建远端读取流');
      const sink = fs.createWriteStream(local, { highWaterMark: TRANSFER_CHUNK_BYTES });
      await pipeline(source, sink);
      const written = await fsp.stat(local);
      return { ok: true, bytes: written.size, localPath: local, error: '' };
    } catch (error) {
      const text = remoteErrorText(error);
      log('warn', '下载失败（' + hostId + ' ' + target + ' -> ' + local + '）：' + text);
      return { ok: false, bytes: 0, localPath: local, error: '下载失败：' + (error !== null && typeof error === 'object' && typeof error.code === 'string' && LOCAL_ERROR_TEXT.has(error.code) ? localErrorText(error) : text) };
    } finally {
      if (lease !== null) await lease.release();
    }
  }
  // @AI-End L1m2N 20261104 DSH

  // @AI-Begin O3p4Q 20261104 DSH
  /**
   * Release every lease still held by an open stream and mark the service
   * disposed. Idempotent; the SSH manager itself is owned by the caller.
   * @returns a promise resolved once all leases settled.
   */
  async function dispose() {
    const pending = Array.from(openLeases);
    openLeases.clear();
    await Promise.all(pending.map((lease) => lease.release()));
    log('info', '文件服务已释放');
  }

  return {
    list,
    stat,
    readText,
    writeText,
    mkdir,
    remove,
    rename,
    openReadStream,
    openWriteStream,
    uploadLocal,
    downloadLocal,
    dispose,
  };
}
// @AI-End O3p4Q 20261104 DSH
