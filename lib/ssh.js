// @AI-Begin c4Vk7 20261104 DSH
/**
 * SSH connection pool for the dsh-ssh-terminal Host half.
 *
 * One `ssh2` `Client` is kept per host id. `acquire()` ref-counts the
 * connection and returns a lease the caller must `release()`. Concurrent
 * acquires for the same host share a single pending connect promise, so a
 * burst of tool calls can never open two TCP connections to the same host.
 * Idle connections are recycled after `idleMs`; anything the peer closes or
 * errors out is evicted from the pool immediately.
 *
 * `exec()` runs one command with a hard timeout and bounded output (head and
 * tail of each stream, 256 KiB total). `probe()` is a throwaway connection used
 * by the "test connection" button and never touches the pool.
 *
 * @module dsh-ssh-terminal/lib/ssh
 */
import { Client } from 'ssh2';
// @AI-End c4Vk7 20261104 DSH

// @AI-Begin d8Mq2 20261104 DSH
/** Default time an unreferenced connection stays in the pool. */
const DEFAULT_IDLE_MS = 120000;

/** Default TCP + handshake budget. */
const DEFAULT_READY_TIMEOUT_MS = 20000;

/** Default keepalive probe interval. */
const DEFAULT_KEEPALIVE_MS = 20000;

/** Default budget for opening an SFTP channel. */
const DEFAULT_SFTP_TIMEOUT_MS = 15000;

/** Per-stream output cap (stdout and stderr are capped independently). */
const MAX_STREAM_BYTES = 262144;

/** Bytes kept from each end of a capped stream (128 KiB head + 128 KiB tail). */
const STREAM_EDGE_BYTES = 131072;

/** Never let a caller ask for a nonsensical exec timeout. */
const MIN_EXEC_TIMEOUT_MS = 100;
const MAX_EXEC_TIMEOUT_MS = 600000;
const DEFAULT_EXEC_TIMEOUT_MS = 60000;

/** Command used by `probe()`; two lines: `uname -s -r -m` and `user@host`. */
const PROBE_COMMAND = 'uname -s -r -m; echo "$(id -un)@$(hostname)"';
// @AI-End d8Mq2 20261104 DSH

// @AI-Begin e2Rw5 20261104 DSH
/**
 * Whether one value is a plain JSON object.
 * @param value - candidate value.
 * @returns true for plain objects.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Turn an unknown thrown value into readable text.
 * @param error - thrown value.
 * @returns the message, never empty.
 */
function messageOf(error) {
  if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message;
  const text = String(error ?? '').trim();
  return text === '' ? '未知错误' : text;
}

/**
 * Build one Chinese error while keeping the original cause.
 * @param message - Chinese, actionable message.
 * @param cause - original error.
 * @param code - stable machine-readable code.
 * @returns the error to throw.
 */
function chineseError(message, cause = undefined, code = 'SSH_ERROR') {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

/**
 * Read one trimmed string field.
 * @param value - raw value.
 * @returns the trimmed string, or an empty string.
 */
function textOf(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/**
 * Read one positive integer field with a fallback.
 * @param value - raw value.
 * @param fallback - value used when unset or invalid.
 * @returns the integer.
 */
function positiveInt(value, fallback) {
  const parsed = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.trunc(parsed);
}

/** Clamp one number into a range.
 * @param value - raw value.
 * @param min - lower bound.
 * @param max - upper bound.
 * @param fallback - value used when `value` is not a finite number (defaults to `min`).
 * @returns the clamped integer.
 */
function clampInt(value, min, max, fallback = min) {
  const parsed = typeof value === 'string' ? Number(value.trim()) : value;
  const base = typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : fallback;
  return Math.min(max, Math.max(min, Math.trunc(base)));
}

/**
 * Quote one value for a POSIX shell (`'` becomes `'\''`).
 * @param value - raw argument.
 * @returns the single-quoted shell word.
 */
function quoteShellArg(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

/**
 * Advance one buffer offset past UTF-8 continuation bytes so a slice starts on
 * a character boundary.
 * @param buffer - source buffer.
 * @param index - candidate start offset.
 * @returns the aligned offset.
 */
function alignUtf8Start(buffer, index) {
  let at = index;
  while (at < buffer.length && (buffer[at] & 0xc0) === 0x80) at += 1;
  return at;
}
// @AI-End e2Rw5 20261104 DSH

// @AI-Begin f6Ty3 20261104 DSH
/**
 * Map a low-level connect error onto one actionable Chinese reason.
 * @param error - ssh2 / socket error.
 * @returns the reason text.
 */
function connectFailureReason(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  const level = typeof error?.level === 'string' ? error.level : '';
  const raw = messageOf(error);
  if (level === 'client-authentication') return '认证失败，请检查用户名、密码或私钥（' + raw + '）';
  if (level === 'client-timeout') return '握手超时，请检查网络与防火墙';
  switch (code) {
    case 'ECONNREFUSED':
      return '连接被拒绝，请确认 SSH 服务已启动且端口正确';
    case 'ETIMEDOUT':
      return '连接超时，请检查网络与防火墙';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return '无法解析主机名，请检查地址是否正确';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return '网络不可达，请检查本机网络或路由';
    case 'ECONNRESET':
      return '连接被对端重置，请稍后重试';
    case 'EPIPE':
      return '连接已断开，请重试';
    default:
      return raw;
  }
}

/**
 * Wrap a failed connect attempt.
 * @param error - original error.
 * @param target - `{ host, port }`.
 * @returns the Chinese error carrying the cause.
 */
function wrapConnectError(error, target) {
  return chineseError(
    '连接 ' + target.host + ':' + target.port + ' 失败：' + connectFailureReason(error),
    error,
    'SSH_CONNECT_FAILED',
  );
}

/**
 * Pick the remote software version out of an ssh2 client / banner text.
 * @param client - ssh2 client (may expose `_remoteVer`).
 * @param bannerText - text received through the `banner` event.
 * @returns the version string, or an empty string.
 */
function detectServerVersion(client, bannerText) {
  const direct = client?._remoteVer;
  if (typeof direct === 'string' && direct !== '') return direct;
  const matched = /SSH-[\d.]+-(\S+)/.exec(String(bannerText ?? ''));
  return matched === null ? '' : matched[1];
}
// @AI-End f6Ty3 20261104 DSH

// @AI-Begin g9Lp4 20261104 DSH
/**
 * Collect one command stream while keeping only its head and tail.
 *
 * At most `limit` bytes are retained. Once the stream grows past the cap the
 * tail is kept as the most recent `limit / 2` bytes and the head as the first
 * `limit / 2` bytes, so both the beginning (usually the error header) and the
 * end (usually the actual result) survive.
 */
class BoundedOutput {
  /**
   * @param limit - total byte cap.
   * @param edge - bytes kept from each end once the cap is exceeded.
   */
  constructor(limit = MAX_STREAM_BYTES, edge = STREAM_EDGE_BYTES) {
    this.limit = limit;
    this.edge = Math.min(edge, limit);
    this.headChunks = [];
    this.headBytes = 0;
    this.chunks = [];
    this.bytes = 0;
    this.total = 0;
    this.trimmed = false;
  }

  /**
   * Append one chunk.
   * @param chunk - Buffer from the ssh2 channel.
   * @returns void
   */
  push(chunk) {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) return;
    this.total += chunk.length;
    if (this.headBytes < this.edge) {
      const take = Math.min(chunk.length, this.edge - this.headBytes);
      this.headChunks.push(chunk.subarray(0, take));
      this.headBytes += take;
    }
    this.chunks.push(chunk);
    this.bytes += chunk.length;
    while (this.bytes > this.limit) {
      const first = this.chunks[0];
      const need = this.bytes - this.limit;
      if (first.length <= need) {
        this.chunks.shift();
        this.bytes -= first.length;
      } else {
        this.chunks[0] = Buffer.from(first.subarray(need));
        this.bytes -= need;
      }
      this.trimmed = true;
    }
  }

  /**
   * Take the last `size` bytes currently retained.
   * @param size - wanted byte count.
   * @returns the chunks, oldest first.
   */
  takeTail(size) {
    const wanted = Math.min(size, this.bytes);
    const parts = [];
    let remaining = wanted;
    for (let index = this.chunks.length - 1; index >= 0 && remaining > 0; index -= 1) {
      const chunk = this.chunks[index];
      if (chunk.length <= remaining) {
        parts.unshift(chunk);
        remaining -= chunk.length;
      } else {
        parts.unshift(chunk.subarray(chunk.length - remaining));
        remaining = 0;
      }
    }
    // The first retained byte may sit inside a UTF-8 sequence; skip forward so
    // the decoded text does not start with a replacement character.
    if (parts.length > 0) parts[0] = Buffer.from(parts[0].subarray(alignUtf8Start(parts[0], 0)));
    return parts;
  }

  /**
   * Finish the stream: decode what was kept and report whether it was cut.
   * @returns `{ text, truncated }`.
   */
  result() {
    const text = this.trimmed
      ? Buffer.concat([...this.headChunks, ...this.takeTail(this.edge)]).toString('utf8')
      : Buffer.concat(this.chunks).toString('utf8');
    this.chunks = [];
    this.headChunks = [];
    this.bytes = 0;
    this.headBytes = 0;
    return { text, truncated: this.trimmed };
  }
}
// @AI-End g9Lp4 20261104 DSH

// @AI-Begin h5Nz8 20261104 DSH
/**
 * Shape an ExecResult (all fields always present, even on failure).
 * @param fields - partial result.
 * @returns the complete result.
 */
function execResult(fields) {
  return {
    ok: fields.ok === true,
    code: typeof fields.code === 'number' ? fields.code : null,
    signal: typeof fields.signal === 'string' ? fields.signal : '',
    stdout: typeof fields.stdout === 'string' ? fields.stdout : '',
    stderr: typeof fields.stderr === 'string' ? fields.stderr : '',
    durationMs: typeof fields.durationMs === 'number' ? fields.durationMs : 0,
    truncated: {
      stdout: fields.truncated?.stdout === true,
      stderr: fields.truncated?.stderr === true,
    },
    error: typeof fields.error === 'string' ? fields.error : '',
    errorCode: typeof fields.errorCode === 'string' ? fields.errorCode : '',
  };
}

/**
 * Shape a ProbeResult.
 * @param fields - partial result.
 * @returns the complete result.
 */
function probeResult(fields) {
  return {
    ok: fields.ok === true,
    message: typeof fields.message === 'string' ? fields.message : '',
    latencyMs: typeof fields.latencyMs === 'number' ? fields.latencyMs : 0,
    serverVersion: typeof fields.serverVersion === 'string' ? fields.serverVersion : '',
    platform: typeof fields.platform === 'string' ? fields.platform : '',
    hostname: typeof fields.hostname === 'string' ? fields.hostname : '',
    user: typeof fields.user === 'string' ? fields.user : '',
    error: typeof fields.error === 'string' ? fields.error : '',
  };
}
// @AI-End h5Nz8 20261104 DSH

// @AI-Begin i7Wc3 20261104 DSH
/**
 * Normalize the ssh2 connect options out of one resolved host record.
 *
 * `resolveHost` is owned by the store: it returns plaintext credentials for the
 * duration of one call. Authentication kind comes from `record.auth.kind` when
 * present, otherwise it is inferred from the credentials that were supplied.
 *
 * @param record - resolved host record.
 * @param hostId - host id used in error messages.
 * @param defaults - `{ readyTimeoutMs, keepaliveMs }`.
 * @returns `{ config, target }` ready for `client.connect(config)`.
 */
function buildConnectOptions(record, hostId, defaults) {
  if (!isPlainObject(record)) {
    throw chineseError('主机「' + hostId + '」的配置无效，请重新保存该主机', undefined, 'INVALID_HOST');
  }
  const host = textOf(record.host);
  if (host === '') throw chineseError('主机「' + hostId + '」缺少地址，请重新保存该主机', undefined, 'INVALID_HOST');
  const port = positiveInt(record.port, 22);
  if (port < 1 || port > 65535) throw chineseError('主机「' + hostId + '」的端口非法（应为 1-65535）', undefined, 'INVALID_HOST');
  // `resolveHost` returns `username`; accept `user` too because the legacy
  // ~/.dsh/dsh-ssh.json import uses that spelling.
  const username = textOf(record.username) || textOf(record.user);
  if (username === '') throw chineseError('主机「' + hostId + '」缺少用户名，请重新保存该主机', undefined, 'INVALID_HOST');

  const auth = isPlainObject(record.auth) ? record.auth : null;
  // Secrets keep their exact bytes (trimming would break a password that ends
  // with a space); only the presence check trims.
  const password = typeof record.password === 'string' ? record.password : typeof auth?.password === 'string' ? auth.password : '';
  const privateKey = record.privateKey ?? auth?.privateKey;
  const passphrase = typeof record.passphrase === 'string' ? record.passphrase : typeof auth?.passphrase === 'string' ? auth.passphrase : '';
  let kind = textOf(auth?.kind).toLowerCase() || textOf(record.authKind).toLowerCase();
  if (kind === '') {
    if (privateKey !== undefined && privateKey !== null && privateKey !== '') kind = 'key';
    else if (password !== '') kind = 'password';
    else kind = 'agent';
  }

  const readyTimeout = positiveInt(record.readyTimeout, defaults.readyTimeoutMs);
  const config = {
    host,
    port,
    username,
    readyTimeout,
    keepaliveInterval: defaults.keepaliveMs,
    keepaliveCountMax: 3,
    tryKeyboard: false,
  };

  if (kind === 'password') {
    if (password === '') {
      throw chineseError('主机「' + hostId + '」未配置密码，请先在主机设置里填写密码', undefined, 'AUTH_MISSING');
    }
    config.password = password;
  } else if (kind === 'key') {
    if (privateKey === undefined || privateKey === null || (typeof privateKey === 'string' && privateKey.trim() === '')) {
      throw chineseError('主机「' + hostId + '」使用私钥认证，但没有读到私钥内容，请检查私钥路径', undefined, 'AUTH_MISSING');
    }
    config.privateKey = privateKey;
    if (passphrase !== '') config.passphrase = passphrase;
  } else if (kind === 'agent') {
    const agent = textOf(record.agent) || textOf(process.env.SSH_AUTH_SOCK);
    if (agent === '') {
      throw chineseError(
        '主机「' + hostId + '」使用 ssh-agent 认证，但当前进程没有 SSH_AUTH_SOCK 环境变量，请改用密码或私钥认证',
        undefined,
        'AUTH_MISSING',
      );
    }
    config.agent = agent;
  } else {
    throw chineseError('主机「' + hostId + '」的认证方式「' + kind + '」不受支持，可选：password / key / agent', undefined, 'INVALID_HOST');
  }

  return { config, target: { host, port } };
}
// @AI-End i7Wc3 20261104 DSH

// @AI-Begin j2Bf6 20261104 DSH
/**
 * Create the SSH connection manager.
 *
 * @param {object} options - manager options.
 * @param {(hostId: string) => Promise<object>} options.resolveHost - resolves plaintext connection settings.
 * @param {object|null} [options.logger] - `{ info, warn, error }`, may be null.
 * @param {(config: object) => import('ssh2').Client} [options.connect] - client factory (tests inject a fake).
 * @param {number} [options.idleMs] - idle recycle delay, 0 disables recycling.
 * @param {number} [options.readyTimeoutMs] - connect budget.
 * @param {number} [options.keepaliveMs] - keepalive interval.
 * @returns the manager API used by tools, routes and the session manager.
 */
export function createSshManager(options) {
  const source = isPlainObject(options) ? options : {};
  if (typeof source.resolveHost !== 'function') {
    throw chineseError('createSshManager 缺少 resolveHost', undefined, 'INVALID_OPTIONS');
  }
  const logger = isPlainObject(source.logger) ? source.logger : null;
  const connectFactory = typeof source.connect === 'function' ? source.connect : () => new Client();
  const idleMs = source.idleMs === 0 ? 0 : positiveInt(source.idleMs, DEFAULT_IDLE_MS);
  const readyTimeoutMs = positiveInt(source.readyTimeoutMs, DEFAULT_READY_TIMEOUT_MS);
  const keepaliveMs = positiveInt(source.keepaliveMs, DEFAULT_KEEPALIVE_MS);
  const defaults = { readyTimeoutMs, keepaliveMs };

  /** hostId -> live pool entry. */
  const pool = new Map();
  /** hostId -> in-flight connect promise (single-flight). */
  const pending = new Map();
  /** Connections opened outside the pool (probe), so dispose() can close them. */
  const detached = new Set();
  /** Set by `dispose()`; a late connect must not resurrect the pool. */
  let disposed = false;

  /**
   * Log through the optional logger.
   * @param level - `info` / `warn` / `error`.
   * @param message - message text.
   * @param extra - optional value.
   * @returns void
   */
  function log(level, message, extra = undefined) {
    const target = logger?.[level];
    if (typeof target !== 'function') return;
    try {
      target.call(logger, extra === undefined ? message : message + ' ' + messageOf(extra));
    } catch {
      // A broken logger must never break a connection.
    }
  }

  /**
   * Resolve one host record through the store.
   * @param hostId - host id.
   * @returns the record.
   */
  async function resolveRecord(hostId) {
    try {
      const record = await source.resolveHost(hostId);
      if (!isPlainObject(record)) {
        throw chineseError('主机「' + hostId + '」不存在或配置无效，请先在主机列表中新增', undefined, 'HOST_NOT_FOUND');
      }
      return record;
    } catch (error) {
      if (error instanceof Error && typeof error.code === 'string' && error.code.startsWith('SSH_')) throw error;
      throw chineseError('读取主机「' + hostId + '」配置失败：' + messageOf(error), error, 'HOST_NOT_FOUND');
    }
  }

  /**
   * Open one ssh2 connection and wait for `ready`.
   * @param hostId - host id, for messages only.
   * @param record - resolved host record.
   * @returns `{ client, serverVersion }`.
   */
  function openConnection(hostId, record) {
    const { config, target } = buildConnectOptions(record, hostId, defaults);
    return new Promise((resolve, reject) => {
      let client;
      try {
        client = connectFactory(config);
      } catch (error) {
        reject(wrapConnectError(error, target));
        return;
      }
      let settled = false;
      let bannerText = '';
      const deadline = setTimeout(() => {
        fail(chineseError('连接 ' + target.host + ':' + target.port + ' 超时（' + config.readyTimeout + 'ms），请检查网络或防火墙', undefined, 'SSH_TIMEOUT'));
      }, config.readyTimeout + 2000);

      /**
       * Settle the attempt exactly once.
       * @param error - failure, or null on success.
       * @returns void
       */
      function fail(error) {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        try {
          client?.end();
        } catch {
          // The client may already be gone.
        }
        try {
          client?.destroy?.();
        } catch {
          // Optional method on fakes.
        }
        reject(error);
      }

      client.on('banner', (message) => {
        bannerText = String(message ?? '');
      });
      client.on('ready', () => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolve({ client, serverVersion: detectServerVersion(client, bannerText) });
      });
      client.on('error', (error) => {
        if (settled) {
          log('warn', 'SSH 连接出错（' + target.host + ':' + target.port + '）', error);
          return;
        }
        fail(wrapConnectError(error, target));
      });
      try {
        client.connect(config);
      } catch (error) {
        fail(wrapConnectError(error, target));
      }
    });
  }

  /**
   * Close one ssh2 client and wait (briefly) for the socket to go away.
   * @param client - ssh2 client.
   * @returns a promise resolved once the close attempt settled.
   */
  function endClient(client) {
    if (client === null || client === undefined) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        resolve();
      };
      const guard = setTimeout(finish, 2000);
      if (typeof guard.unref === 'function') guard.unref();
      try {
        client.once?.('close', finish);
      } catch {
        // Fake clients may not implement once().
      }
      try {
        client.end();
      } catch {
        // Already closed.
      }
      // `end()` on a dead socket sometimes never emits close; the guard covers it.
    });
  }

  /**
   * Register one connected client as the pooled connection of a host.
   * @param hostId - host id.
   * @param client - ssh2 client.
   * @returns the entry.
   */
  function addEntry(hostId, client) {
    const entry = {
      hostId,
      client,
      refs: 0,
      idleTimer: null,
      closed: false,
      sftp: null,
    };
    const evict = (reason) => {
      if (entry.closed) return;
      entry.closed = true;
      clearIdle(entry);
      entry.sftp = null;
      if (pool.get(hostId) === entry) pool.delete(hostId);
      log('info', 'SSH 连接已移除（' + hostId + '）：' + reason);
    };
    client.on('close', () => evict('对端关闭'));
    client.on('end', () => evict('对端结束'));
    client.on('error', (error) => {
      log('warn', 'SSH 连接异常（' + hostId + '）', error);
      evict('连接异常：' + messageOf(error));
    });
    pool.set(hostId, entry);
    return entry;
  }

  /**
   * Clear one entry's idle timer.
   * @param entry - pool entry.
   * @returns void
   */
  function clearIdle(entry) {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  /**
   * Schedule idle recycling for a connection nobody holds any more.
   * @param entry - pool entry.
   * @returns void
   */
  function scheduleIdle(entry) {
    clearIdle(entry);
    if (idleMs <= 0 || entry.closed) return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      if (entry.closed || entry.refs > 0) return;
      entry.closed = true;
      if (pool.get(entry.hostId) === entry) pool.delete(entry.hostId);
      log('info', 'SSH 空闲连接已回收（' + entry.hostId + '）');
      void endClient(entry.client);
    }, idleMs);
    if (typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();
  }

  /**
   * Increment the reference count of one entry and cancel its idle timer.
   * @param entry - pool entry.
   * @returns the entry.
   */
  function retain(entry) {
    entry.refs += 1;
    clearIdle(entry);
    return entry;
  }

  /**
   * Decrement the reference count and idle-recycle at zero.
   * @param entry - pool entry.
   * @returns void
   */
  function releaseEntry(entry) {
    entry.refs = Math.max(0, entry.refs - 1);
    if (entry.refs === 0) scheduleIdle(entry);
  }

  /**
   * Start (or join) the single in-flight connect of one host.
   * @param hostId - host id.
   * @returns the connected entry.
   */
  function connectEntry(hostId) {
    const existing = pending.get(hostId);
    if (existing !== undefined) return existing;
    const promise = (async () => {
      const record = await resolveRecord(hostId);
      const { client } = await openConnection(hostId, record);
      if (disposed) {
        // The plugin was unloaded while this connect was in flight.
        await endClient(client);
        throw chineseError('SSH 连接管理器已释放，无法再建立连接', undefined, 'SSH_DISPOSED');
      }
      log('info', 'SSH 连接成功（' + hostId + '）');
      return addEntry(hostId, client);
    })();
    pending.set(hostId, promise);
    // Clear the single-flight slot whatever the outcome; swallow the rejection
    // here because every waiter has its own copy of the promise.
    promise.then(
      () => {},
      () => {},
    ).then(() => {
      if (pending.get(hostId) === promise) pending.delete(hostId);
    });
    return promise;
  }

  /**
   * Open an SFTP channel on a lease, cached for the lease lifetime.
   * @param entry - pool entry.
   * @param timeoutMs - channel open budget.
   * @returns the SFTP wrapper.
   */
  function openSftp(entry, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(chineseError('打开 SFTP 通道超时（' + timeoutMs + 'ms），请稍后重试', undefined, 'SFTP_TIMEOUT'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        entry.client.sftp((error, sftp) => {
          if (settled) {
            try {
              sftp?.end?.();
            } catch {
              // Ignore.
            }
            return;
          }
          settled = true;
          clearTimeout(timer);
          if (error) {
            reject(chineseError('打开 SFTP 通道失败：' + messageOf(error), error, 'SFTP_FAILED'));
            return;
          }
          resolve(sftp);
        });
      } catch (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(chineseError('打开 SFTP 通道失败：' + messageOf(error), error, 'SFTP_FAILED'));
      }
    });
  }

  /**
   * Build the lease handed to callers.
   * @param entry - pool entry.
   * @returns the lease.
   */
  function createLease(entry) {
    let released = false;
    let sftpPromise = null;
    return {
      hostId: entry.hostId,
      get connection() {
        return entry.client;
      },
      sftp(timeoutMs = DEFAULT_SFTP_TIMEOUT_MS) {
        if (entry.closed) {
          return Promise.reject(chineseError('SSH 连接已断开，无法打开 SFTP 通道', undefined, 'SSH_CLOSED'));
        }
        if (sftpPromise !== null) return sftpPromise;
        const budget = clampInt(timeoutMs, MIN_EXEC_TIMEOUT_MS, MAX_EXEC_TIMEOUT_MS);
        const promise = openSftp(entry, budget).catch((error) => {
          // A failed attempt must not poison the lease: allow one retry.
          sftpPromise = null;
          throw error;
        });
        sftpPromise = promise;
        return promise;
      },
      release() {
        if (released) return;
        released = true;
        releaseEntry(entry);
      },
    };
  }

  /**
   * Run one already-composed command line on a leased connection.
   * @param lease - connection lease.
   * @param command - shell command.
   * @param timeoutMs - hard budget.
   * @returns the ExecResult (never rejects).
   */
  function runExec(lease, command, timeoutMs) {
    return new Promise((resolve) => {
      const started = Date.now();
      const stdout = new BoundedOutput();
      const stderr = new BoundedOutput();
      const timeoutMessage = '命令执行超时（' + timeoutMs + 'ms）';
      let settled = false;
      let timedOut = false;
      let stream = null;

      const timer = setTimeout(() => {
        timedOut = true;
        // Answer the caller right away: a blocked peer must not stretch the
        // timeout by however long CHANNEL_CLOSE takes to come back.
        finish(null, '', timeoutMessage);
        if (stream === null) return;
        try {
          stream.signal?.('TERM');
        } catch {
          // Channel without signal support.
        }
        try {
          stream.close?.();
        } catch {
          // Already closed.
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      /**
       * Settle the exec exactly once.
       * @param code - exit code or null.
       * @param signal - exit signal name or ''.
       * @param errorText - Chinese failure text, or ''.
       * @returns void
       */
      function finish(code, signal, errorText) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const out = stdout.result();
        const err = stderr.result();
        const exitCode = typeof code === 'number' ? code : null;
        resolve(
          execResult({
            ok: errorText === '' && exitCode === 0,
            code: exitCode,
            signal: typeof signal === 'string' ? signal : '',
            stdout: out.text,
            stderr: err.text,
            durationMs: Date.now() - started,
            truncated: { stdout: out.truncated, stderr: err.truncated },
            error: errorText,
          }),
        );
      }

      try {
        lease.connection.exec(command, (error, opened) => {
          if (error) {
            finish(null, '', '打开命令通道失败：' + messageOf(error));
            return;
          }
          stream = opened;
          opened.on('data', (chunk) => {
            if (!settled) stdout.push(chunk);
          });
          opened.stderr?.on('data', (chunk) => {
            if (!settled) stderr.push(chunk);
          });
          opened.on('close', (code, signal) => finish(code, signal, timedOut ? timeoutMessage : ''));
          opened.on('error', (channelError) => finish(null, '', '命令通道出错：' + messageOf(channelError)));
        });
      } catch (error) {
        finish(null, '', '执行命令失败：' + messageOf(error));
      }
    });
  }

  const manager = {
    /**
     * Borrow one connected client. The caller must call `lease.release()`.
     * @param hostId - host id.
     * @returns the lease.
     */
    async acquire(hostId) {
      const id = textOf(hostId);
      if (id === '') throw chineseError('缺少主机标识，无法建立 SSH 连接', undefined, 'INVALID_HOST');
      if (disposed) throw chineseError('SSH 连接管理器已释放，无法再建立连接', undefined, 'SSH_DISPOSED');
      // Two passes: a pooled connection may be evicted between the check and
      // the next tick, in which case we retry once with a fresh connect.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const pooled = pool.get(id);
        if (pooled !== undefined && !pooled.closed) return createLease(retain(pooled));
        const joined = await connectEntry(id);
        if (!joined.closed) return createLease(retain(joined));
      }
      throw chineseError('无法连接到主机「' + id + '」，请检查主机配置与网络', undefined, 'SSH_CONNECT_FAILED');
    },

    /**
     * Acquire, run, release.
     * @param hostId - host id.
     * @param fn - work to do with the lease.
     * @returns whatever `fn` returned.
     */
    async withLease(hostId, fn) {
      if (typeof fn !== 'function') throw chineseError('withLease 需要一个回调函数', undefined, 'INVALID_ARGUMENT');
      const lease = await manager.acquire(hostId);
      try {
        return await fn(lease);
      } finally {
        lease.release();
      }
    },

    /**
     * Run one command. `cwd` is prefixed as `cd <cwd> && <command>`.
     * Failures (including a missing host) come back as `ok:false` results, not
     * thrown errors, so tools can render them.
     * @param hostId - host id.
     * @param options - `{ command, timeoutMs, cwd }`.
     * @returns the ExecResult.
     */
    async exec(hostId, options = {}) {
      const settings = isPlainObject(options) ? options : {};
      const command = typeof settings.command === 'string' ? settings.command : '';
      if (command.trim() === '') return execResult({ error: '命令不能为空' });
      const timeoutMs = clampInt(settings.timeoutMs, MIN_EXEC_TIMEOUT_MS, MAX_EXEC_TIMEOUT_MS, DEFAULT_EXEC_TIMEOUT_MS);
      const cwd = textOf(settings.cwd);
      const line = cwd === '' ? command : 'cd ' + quoteShellArg(cwd) + ' && ' + command;
      const started = Date.now();
      try {
        return await manager.withLease(hostId, (lease) => runExec(lease, line, timeoutMs));
      } catch (error) {
        return execResult({
          durationMs: Date.now() - started,
          error: messageOf(error),
          errorCode: typeof error?.code === 'string' ? error.code : '',
        });
      }
    },

    /**
     * Test connectivity with a throwaway connection.
     * @param hostId - host id.
     * @returns the ProbeResult (never rejects).
     */
    async probe(hostId) {
      const started = Date.now();
      const id = textOf(hostId);
      if (id === '') return probeResult({ message: '缺少主机标识', error: '缺少主机标识' });
      let record;
      try {
        record = await resolveRecord(id);
      } catch (error) {
        return probeResult({ message: messageOf(error), error: messageOf(error), latencyMs: Date.now() - started });
      }
      // Validate the record up front so a bad host reports a precise message
      // instead of a generic connect failure.
      try {
        buildConnectOptions(record, id, defaults);
      } catch (error) {
        return probeResult({ message: messageOf(error), error: messageOf(error), latencyMs: Date.now() - started });
      }
      let opened;
      try {
        opened = await openConnection(id, record);
      } catch (error) {
        return probeResult({
          message: messageOf(error),
          error: messageOf(error),
          latencyMs: Date.now() - started,
        });
      }
      const connectMs = Date.now() - started;
      const client = opened.client;
      detached.add(client);
      try {
        const command = new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), 10000);
          if (typeof timer.unref === 'function') timer.unref();
          try {
            client.exec(PROBE_COMMAND, (error, stream) => {
              if (error) {
                clearTimeout(timer);
                resolve({ error: messageOf(error), text: '' });
                return;
              }
              let text = '';
              let finished = false;
              const stop = (payload) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                resolve(payload);
              };
              stream.on('data', (chunk) => {
                if (text.length < 8192) text += chunk.toString('utf8');
              });
              stream.on('close', () => stop({ text }));
              stream.on('error', (streamError) => stop({ error: messageOf(streamError), text }));
            });
          } catch (error) {
            clearTimeout(timer);
            resolve({ error: messageOf(error), text: '' });
          }
        });
        const outcome = await command;
        if (outcome === null) {
          return probeResult({
            message: '连接成功，但执行探活命令超时',
            latencyMs: connectMs,
            serverVersion: opened.serverVersion,
            error: '执行探活命令超时（10000ms）',
          });
        }
        const lines = String(outcome.text ?? '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== '');
        const platform = lines[0] ?? '';
        const who = lines[1] ?? '';
        const at = who.indexOf('@');
        const user = at === -1 ? who : who.slice(0, at);
        const hostname = at === -1 ? '' : who.slice(at + 1);
        if (typeof outcome.error === 'string' && outcome.error !== '') {
          return probeResult({
            message: '连接成功，但探活命令失败：' + outcome.error,
            latencyMs: connectMs,
            serverVersion: opened.serverVersion,
            platform,
            hostname,
            user,
            error: outcome.error,
          });
        }
        const suffix = opened.serverVersion === '' ? '' : '，服务端 ' + opened.serverVersion;
        return probeResult({
          ok: true,
          message: '连接正常，耗时 ' + connectMs + 'ms' + suffix,
          latencyMs: connectMs,
          serverVersion: opened.serverVersion,
          platform,
          hostname,
          user,
        });
      } finally {
        detached.delete(client);
        await endClient(client);
      }
    },

    /**
     * Number of pooled connections (health endpoint).
     * @returns the count.
     */
    size() {
      return pool.size;
    },

    /**
     * Close every pooled and throwaway connection.
     * @returns a promise resolved once all sockets settled.
     */
    async dispose() {
      disposed = true;
      const entries = [...pool.values()];
      pool.clear();
      for (const entry of entries) {
        entry.closed = true;
        clearIdle(entry);
      }
      const extra = [...detached];
      detached.clear();
      const pendingConnects = [...pending.values()];
      pending.clear();
      await Promise.all([
        ...entries.map((entry) => endClient(entry.client)),
        ...extra.map((client) => endClient(client)),
        ...pendingConnects.map((promise) => promise.then(
          (entry) => endClient(entry.client),
          () => undefined,
        )),
      ]);
      log('info', 'SSH 连接管理器已释放');
    },
  };

  return manager;
}
// @AI-End j2Bf6 20261104 DSH
