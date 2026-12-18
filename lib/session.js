// @AI-Begin k3Hv9 20261104 DSH
/**
 * PTY session manager for the dsh-ssh-terminal Host half.
 *
 * A session owns one interactive shell channel on top of its own pooled SSH
 * connection (it holds a lease for its whole lifetime, so an idle `exec`
 * connection getting recycled can never kill an open terminal).
 *
 * Output is kept in a byte-bounded ring: the newest `bufferBytes` bytes are
 * retained, trimming always lands on a UTF-8 character boundary, and `cursor`
 * counts bytes written since the session was created so a reconnect can resume
 * with `read({ since })`. Each session also keeps a `StringDecoder` so live
 * subscribers never receive a split multi-byte character.
 *
 * @module dsh-ssh-terminal/lib/session
 */
import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
// @AI-End k3Hv9 20261104 DSH

// @AI-Begin m6Qa2 20261104 DSH
/** Default concurrent session limit. */
const DEFAULT_MAX_SESSIONS = 16;

/** Default ring size (256 KiB). */
const DEFAULT_BUFFER_BYTES = 262144;

/** Smallest usable ring, so tests can shrink it aggressively. */
const MIN_BUFFER_BYTES = 16;

/** Default PTY geometry. */
const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 32;

/** PTY geometry bounds enforced by `resize()`. */
const MIN_COLS = 20;
const MAX_COLS = 500;
const MIN_ROWS = 5;
const MAX_ROWS = 200;

/** Default bytes returned by one `read()` call. */
const DEFAULT_MAX_READ_BYTES = 65536;

/** Ended sessions are dropped after this much idle time (15 minutes). */
const DEFAULT_IDLE_MS = 900000;

/** Budget for opening the shell channel. */
const OPEN_TIMEOUT_MS = 15000;

/** Grace period before an ended channel is force-closed. */
const CLOSE_FORCE_MS = 2000;
// @AI-End m6Qa2 20261104 DSH

// @AI-Begin n8Dt4 20261104 DSH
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
 * Build one Chinese error with a stable code.
 * @param message - Chinese, actionable message.
 * @param cause - original error.
 * @param code - machine-readable code.
 * @returns the error to throw.
 */
function chineseError(message, cause = undefined, code = 'SESSION_ERROR') {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

/**
 * Read one trimmed string.
 * @param value - raw value.
 * @returns the trimmed string or an empty string.
 */
function textOf(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/**
 * Clamp one number into an inclusive range.
 * @param value - raw value.
 * @param min - lower bound.
 * @param max - upper bound.
 * @param fallback - value used when `value` is not a finite number.
 * @returns the clamped integer.
 */
function clampInt(value, min, max, fallback = min) {
  const parsed = typeof value === 'string' ? Number(value.trim()) : value;
  const base = typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : fallback;
  return Math.min(max, Math.max(min, Math.trunc(base)));
}
// @AI-End n8Dt4 20261104 DSH

// @AI-Begin p2Rs7 20261104 DSH
/**
 * Append bytes to a session ring, keeping at most `bufferBytes` bytes and never
 * splitting a UTF-8 character at the trim point.
 *
 * Stored bytes live in `session.chunks`; `session.bufStart` is the absolute
 * byte offset (cursor space) of the first stored byte and `session.total` is
 * the cursor of the next byte to be written.
 *
 * @param session - session record.
 * @param chunk - bytes received from the shell channel.
 * @param limit - ring size in bytes.
 * @returns void
 */
function appendBytes(session, chunk, limit) {
  if (!Buffer.isBuffer(chunk) || chunk.length === 0) return;
  session.total += chunk.length;
  session.chunks.push(chunk);
  session.bufLen += chunk.length;
  while (session.bufLen > limit) {
    const first = session.chunks[0];
    const need = session.bufLen - limit;
    if (first.length <= need) {
      session.chunks.shift();
      session.bufLen -= first.length;
      session.bufStart += first.length;
      continue;
    }
    let cut = need;
    // Skip the remainder of a multi-byte character that the cut split.
    while (cut < first.length && (first[cut] & 0xc0) === 0x80) cut += 1;
    session.chunks[0] = Buffer.from(first.subarray(cut));
    session.bufLen -= cut;
    session.bufStart += cut;
  }
}

/**
 * Read one stored byte by 0-based offset inside the ring.
 * @param session - session record.
 * @param index - offset from the oldest retained byte.
 * @returns the byte, or undefined when out of range.
 */
function byteAt(session, index) {
  let offset = index;
  for (const chunk of session.chunks) {
    if (offset < chunk.length) return chunk[offset];
    offset -= chunk.length;
  }
  return undefined;
}

/**
 * Copy `size` stored bytes starting at `index` into one Buffer.
 * @param session - session record.
 * @param index - offset from the oldest retained byte.
 * @param size - byte count.
 * @returns the copied bytes.
 */
function copyStored(session, index, size) {
  const out = Buffer.allocUnsafe(Math.max(0, size));
  let offset = index;
  let written = 0;
  for (const chunk of session.chunks) {
    if (written >= size) break;
    if (offset >= chunk.length) {
      offset -= chunk.length;
      continue;
    }
    const take = Math.min(chunk.length - offset, size - written);
    chunk.copy(out, written, offset, offset + take);
    written += take;
    offset = 0;
  }
  return out;
}
// @AI-End p2Rs7 20261104 DSH

// @AI-Begin q5Wj3 20261104 DSH
/**
 * Project one session onto the public snapshot shape.
 * @param session - session record.
 * @returns the snapshot.
 */
function snapshot(session) {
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
    cursor: session.total,
  };
}

/**
 * Create the PTY session manager.
 *
 * @param {object} options - manager options.
 * @param {object} options.ssh - the SSH manager from `createSshManager`.
 * @param {object|null} [options.logger] - `{ info, warn, error }`, may be null.
 * @param {number} [options.maxSessions] - concurrent session limit.
 * @param {number} [options.bufferBytes] - ring size per session.
 * @param {number} [options.defaultCols] - default width.
 * @param {number} [options.defaultRows] - default height.
 * @param {number} [options.idleMs] - idle delay before an ended session is dropped.
 * @returns the session manager API used by routes and tools.
 */
export function createSessionManager(options) {
  const source = isPlainObject(options) ? options : {};
  const ssh = isPlainObject(source.ssh) ? source.ssh : null;
  if (ssh === null || typeof ssh.acquire !== 'function') {
    throw chineseError('createSessionManager 缺少 ssh 管理器（需提供 acquire）', undefined, 'INVALID_OPTIONS');
  }
  const logger = isPlainObject(source.logger) ? source.logger : null;
  const maxSessions = Math.max(1, clampInt(source.maxSessions, 1, 1024, DEFAULT_MAX_SESSIONS));
  const bufferBytes = Math.max(MIN_BUFFER_BYTES, clampInt(source.bufferBytes, MIN_BUFFER_BYTES, 16 * 1024 * 1024, DEFAULT_BUFFER_BYTES));
  const defaultCols = clampInt(source.defaultCols, MIN_COLS, MAX_COLS, DEFAULT_COLS);
  const defaultRows = clampInt(source.defaultRows, MIN_ROWS, MAX_ROWS, DEFAULT_ROWS);
  // `0` disables recycling of ended sessions; anything else is a delay.
  const idleMs = source.idleMs === 0 ? 0 : clampInt(source.idleMs, 50, 24 * 3600 * 1000, DEFAULT_IDLE_MS);

  /** sessionId -> session record. */
  const sessions = new Map();
  /** Set by `dispose()`; a late open must not resurrect a session. */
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
      // A broken logger must never break a session.
    }
  }

  /**
   * Look one session up or throw.
   * @param id - session id.
   * @returns the session record.
   */
  function requireSession(id) {
    const key = textOf(id);
    const session = sessions.get(key);
    if (session === undefined) {
      throw chineseError('终端会话「' + key + '」不存在或已关闭', undefined, 'SESSION_NOT_FOUND');
    }
    return session;
  }

  /**
   * Push one event to every subscriber of a session.
   * @param session - session record.
   * @param event - event payload.
   * @returns void
   */
  function notify(session, event) {
    for (const subscriber of [...session.subscribers]) {
      try {
        subscriber(event);
      } catch (error) {
        log('warn', '终端会话订阅者抛错（' + session.id + '）', error);
      }
    }
  }

  /**
   * Clear every timer of one session.
   * @param session - session record.
   * @returns void
   */
  function clearTimers(session) {
    if (session.idleTimer !== null) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    if (session.forceTimer !== null) {
      clearTimeout(session.forceTimer);
      session.forceTimer = null;
    }
  }

  /**
   * Release the connection lease of one session (idempotent).
   * @param session - session record.
   * @returns void
   */
  function releaseLease(session) {
    if (session.lease === null) return;
    const lease = session.lease;
    session.lease = null;
    try {
      lease.release();
    } catch (error) {
      log('warn', '释放终端会话连接失败（' + session.id + '）', error);
    }
  }

  /**
   * Detach the connection listeners installed for one session.
   * @param session - session record.
   * @returns void
   */
  function detachConnectionListeners(session) {
    const connection = session.connection;
    if (connection === null || session.onConnectionGone === null) return;
    const handler = session.onConnectionGone;
    session.onConnectionGone = null;
    try {
      connection.removeListener?.('close', handler);
      connection.removeListener?.('error', handler);
    } catch {
      // Fake or already disposed connections.
    }
  }

  /**
   * Schedule dropping an ended session after the idle delay.
   * @param session - session record.
   * @returns void
   */
  function scheduleIdle(session) {
    clearTimers(session);
    if (idleMs <= 0) return;
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null;
      if (session.removed) return;
      log('info', '终端会话空闲回收（' + session.id + '）');
      removeSession(session, '空闲回收');
    }, idleMs);
    if (typeof session.idleTimer.unref === 'function') session.idleTimer.unref();
  }

  /**
   * End one channel: ask the shell to exit, then force close after a grace
   * period. Safe to call more than once.
   * @param session - session record.
   * @param graceful - whether to type `exit` first.
   * @returns void
   */
  function closeChannel(session, graceful) {
    const stream = session.stream;
    session.stream = null;
    if (stream === null) return;
    if (graceful) {
      try {
        // A PTY only runs the line once it sees carriage return.
        stream.write('exit\r');
      } catch {
        // Channel already gone.
      }
    }
    try {
      stream.end();
    } catch {
      // Already ended.
    }
    session.forceTimer = setTimeout(() => {
      session.forceTimer = null;
      try {
        stream.close?.();
      } catch {
        // Already closed.
      }
    }, CLOSE_FORCE_MS);
    if (typeof session.forceTimer.unref === 'function') session.forceTimer.unref();
  }

  /**
   * Remove one session from the map and free everything it holds.
   * @param session - session record.
   * @param reason - Chinese reason used in the close event and logs.
   * @returns void
   */
  function removeSession(session, reason) {
    if (session.removed) return;
    session.removed = true;
    const wasConnected = session.status === 'connected';
    if (sessions.get(session.id) === session) sessions.delete(session.id);
    detachConnectionListeners(session);
    if (wasConnected) session.status = 'closed';
    clearTimers(session);
    closeChannel(session, wasConnected);
    releaseLease(session);
    notify(session, { type: 'close', reason: reason ?? '' });
    session.subscribers.clear();
    log('info', '终端会话已关闭（' + session.id + '）');
  }

  /**
   * Open one shell channel over an acquired lease.
   * @param connection - ssh2 client.
   * @param settings - `{ term, cols, rows }`.
   * @returns the shell channel.
   */
  function openShell(connection, settings) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(chineseError('打开终端通道超时（' + OPEN_TIMEOUT_MS + 'ms），请稍后重试', undefined, 'SESSION_TIMEOUT'));
      }, OPEN_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        connection.shell({ term: settings.term, cols: settings.cols, rows: settings.rows }, (error, stream) => {
          if (settled) {
            try {
              stream?.close?.();
            } catch {
              // Late channel, nothing to do.
            }
            return;
          }
          settled = true;
          clearTimeout(timer);
          if (error) {
            reject(chineseError('打开终端通道失败：' + messageOf(error), error, 'SESSION_OPEN_FAILED'));
            return;
          }
          resolve(stream);
        });
      } catch (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(chineseError('打开终端通道失败：' + messageOf(error), error, 'SESSION_OPEN_FAILED'));
      }
    });
  }

  /**
   * Translate `{ since, maxBytes }` into one decoded read result.
   * @param session - session record.
   * @param settings - `{ since, maxBytes }`.
   * @returns the read result.
   */
  function readSession(session, settings) {
    const rawSince = settings.since;
    const numericSince = typeof rawSince === 'string' && rawSince.trim() !== '' ? Number(rawSince.trim()) : rawSince;
    let since = typeof numericSince === 'number' && Number.isFinite(numericSince) ? Math.trunc(numericSince) : 0;
    if (since < 0) since = 0;
    const maxBytes = clampInt(settings.maxBytes, 1, bufferBytes, DEFAULT_MAX_READ_BYTES);

    let begin = 0;
    let dropped = false;
    if (since <= 0) {
      // `0` / missing means "give me the latest screen from the start".
      begin = 0;
    } else if (since < session.bufStart || since > session.total) {
      // The cursor predates the retained tail (or belongs to another session):
      // the client missed output, so start from the oldest byte and say so.
      begin = 0;
      dropped = true;
    } else {
      begin = since - session.bufStart;
    }

    let from = begin;
    let end = Math.min(session.bufLen, begin + maxBytes);
    // Never start in the middle of a UTF-8 character...
    while (from < end) {
      const byte = byteAt(session, from);
      if (byte === undefined || (byte & 0xc0) !== 0x80) break;
      from += 1;
    }
    // ...and never stop in the middle of one either.
    while (end > from && end < session.bufLen) {
      const byte = byteAt(session, end);
      if (byte === undefined || (byte & 0xc0) !== 0x80) break;
      end += 1;
    }
    const data = end > from ? copyStored(session, from, end - from).toString('utf8') : '';
    return {
      data,
      cursor: session.bufStart + end,
      dropped,
      status: session.status,
      exited: session.status !== 'connected',
      exitCode: session.exitCode,
      createdAt: session.createdAt,
      hostId: session.hostId,
      cols: session.cols,
      rows: session.rows,
      name: session.name,
    };
  }

  const manager = {
    /**
     * Open one PTY session and return its snapshot right away (no prompt wait).
     * @param input - `{ hostId, cols, rows, term, name }`.
     * @returns the session snapshot.
     */
    async open(input = {}) {
      const settings = isPlainObject(input) ? input : {};
      const hostId = textOf(settings.hostId);
      if (hostId === '') throw chineseError('打开终端会话缺少主机标识', undefined, 'INVALID_ARGUMENT');
      if (disposed) throw chineseError('终端会话管理器已释放，无法再打开会话', undefined, 'SESSION_DISPOSED');
      if (sessions.size >= maxSessions) {
        throw chineseError('终端会话数已达上限（' + maxSessions + '），请先关闭不用的会话', undefined, 'SESSION_LIMIT');
      }
      const cols = clampInt(settings.cols, MIN_COLS, MAX_COLS, defaultCols);
      const rows = clampInt(settings.rows, MIN_ROWS, MAX_ROWS, defaultRows);
      const term = textOf(settings.term) || 'xterm-256color';
      const name = textOf(settings.name);

      let lease;
      try {
        lease = await ssh.acquire(hostId);
      } catch (error) {
        throw chineseError('打开终端会话失败：' + messageOf(error), error, 'SESSION_OPEN_FAILED');
      }
      let stream;
      try {
        stream = await openShell(lease.connection, { term, cols, rows });
      } catch (error) {
        lease.release();
        throw error;
      }
      if (disposed) {
        // Unloaded while the shell channel was being opened.
        try {
          stream.close?.();
        } catch {
          // Already closed.
        }
        lease.release();
        throw chineseError('终端会话管理器已释放，无法再打开会话', undefined, 'SESSION_DISPOSED');
      }

      const session = {
        id: 's' + crypto.randomBytes(4).toString('hex'),
        hostId,
        name,
        term,
        cols,
        rows,
        status: 'connected',
        exitCode: null,
        pid: typeof stream.pid === 'number' ? stream.pid : null,
        createdAt: Date.now(),
        lease,
        connection: lease.connection ?? null,
        stream,
        chunks: [],
        bufLen: 0,
        bufStart: 0,
        total: 0,
        decoder: new StringDecoder('utf8'),
        subscribers: new Set(),
        idleTimer: null,
        forceTimer: null,
        onConnectionGone: null,
        removed: false,
      };

      stream.on('data', (chunk) => {
        if (session.removed) return;
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        appendBytes(session, bytes, bufferBytes);
        const text = session.decoder.write(bytes);
        if (text !== '') notify(session, { type: 'data', data: text, cursor: session.total });
      });
      stream.on('exit', (code) => {
        if (typeof code === 'number') session.exitCode = code;
      });
      stream.on('close', (code) => {
        if (session.removed) return;
        if (typeof code === 'number') session.exitCode = code;
        if (session.status !== 'connected') return;
        session.status = 'exited';
        session.stream = null;
        detachConnectionListeners(session);
        releaseLease(session);
        notify(session, { type: 'exit', exitCode: session.exitCode });
        scheduleIdle(session);
        log('info', '终端会话已退出（' + session.id + '），退出码 ' + String(session.exitCode));
      });
      stream.on('error', (error) => {
        log('warn', '终端会话通道出错（' + session.id + '）', error);
      });

      const onConnectionGone = (error) => {
        if (session.removed || session.status !== 'connected') return;
        log('warn', '终端会话连接已断开（' + session.id + '）', error);
        session.status = 'closed';
        session.stream = null;
        detachConnectionListeners(session);
        releaseLease(session);
        notify(session, { type: 'close', reason: '连接已断开' });
        scheduleIdle(session);
      };
      session.onConnectionGone = onConnectionGone;
      try {
        session.connection?.on?.('close', onConnectionGone);
        session.connection?.on?.('error', onConnectionGone);
      } catch {
        // Fake connections may not be emitters; sessions still work.
      }

      sessions.set(session.id, session);
      log('info', '终端会话已打开（' + session.id + ' @ ' + hostId + '）');
      return snapshot(session);
    },

    /**
     * Write raw client input (including control characters).
     * @param id - session id.
     * @param data - raw text.
     * @returns `{ ok, bytes, error }`.
     */
    async write(id, data) {
      const session = requireSession(id);
      if (session.status !== 'connected' || session.stream === null) {
        return { ok: false, bytes: 0, error: '终端会话已退出，无法写入' };
      }
      const text = typeof data === 'string' ? data : String(data ?? '');
      if (text === '') return { ok: true, bytes: 0, error: '' };
      const bytes = Buffer.byteLength(text, 'utf8');
      try {
        session.stream.write(text, (error) => {
          if (error) log('warn', '写入终端会话失败（' + session.id + '）', error);
        });
      } catch (error) {
        return { ok: false, bytes: 0, error: '写入终端失败：' + messageOf(error) };
      }
      return { ok: true, bytes, error: '' };
    },

    /**
     * Resize the remote PTY.
     * @param id - session id.
     * @param cols - wanted columns (clamped to 20..500).
     * @param rows - wanted rows (clamped to 5..200).
     * @returns `{ ok, cols, rows }`.
     */
    async resize(id, cols, rows) {
      const session = requireSession(id);
      const nextCols = clampInt(cols, MIN_COLS, MAX_COLS, session.cols);
      const nextRows = clampInt(rows, MIN_ROWS, MAX_ROWS, session.rows);
      if (session.status !== 'connected' || session.stream === null) {
        return { ok: false, cols: session.cols, rows: session.rows };
      }
      try {
        session.stream.setWindow(nextRows, nextCols, 0, 0);
      } catch (error) {
        log('warn', '调整终端窗口失败（' + session.id + '）', error);
        return { ok: false, cols: session.cols, rows: session.rows };
      }
      session.cols = nextCols;
      session.rows = nextRows;
      return { ok: true, cols: session.cols, rows: session.rows };
    },

    /**
     * Read buffered output from one cursor.
     * @param id - session id.
     * @param settings - `{ since, maxBytes }`.
     * @returns the read result.
     */
    read(id, settings = {}) {
      return readSession(requireSession(id), isPlainObject(settings) ? settings : {});
    },

    /**
     * Subscribe to live output/exit/close events.
     * @param id - session id.
     * @param fn - callback receiving `{ type, data?, cursor?, exitCode?, reason? }`.
     * @returns the unsubscribe function.
     */
    subscribe(id, fn) {
      const session = requireSession(id);
      if (typeof fn !== 'function') throw chineseError('订阅终端会话需要一个回调函数', undefined, 'INVALID_ARGUMENT');
      session.subscribers.add(fn);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        session.subscribers.delete(fn);
      };
    },

    /**
     * Close one session. Idempotent.
     * @param id - session id.
     * @param reason - Chinese reason kept in the close event.
     * @returns `{ ok }`.
     */
    async close(id, reason = '') {
      const key = textOf(id);
      const session = sessions.get(key);
      if (session === undefined) return { ok: false };
      removeSession(session, textOf(reason) || '主动关闭');
      return { ok: true };
    },

    /**
     * Snapshot every session (no buffer content).
     * @returns the snapshots.
     */
    list() {
      return [...sessions.values()].map(snapshot);
    },

    /**
     * Whether one session still exists.
     * @param id - session id.
     * @returns true when the session is tracked.
     */
    has(id) {
      return sessions.has(textOf(id));
    },

    /**
     * Close every session and release their connections.
     * @returns a promise resolved once all channels were ended.
     */
    async dispose() {
      disposed = true;
      const all = [...sessions.values()];
      const streams = all.map((session) => session.stream).filter((stream) => stream !== null && stream !== undefined);
      for (const session of all) removeSession(session, '插件卸载');
      // Give the peer a moment to see CHANNEL_CLOSE; never block unload for long.
      await Promise.all(
        streams.map(
          (stream) =>
            new Promise((resolve) => {
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(guard);
                resolve();
              };
              const guard = setTimeout(finish, 300);
              if (typeof guard.unref === 'function') guard.unref();
              try {
                stream.once?.('close', finish);
                stream.close?.();
              } catch {
                finish();
              }
            }),
        ),
      );
      sessions.clear();
      log('info', '终端会话管理器已释放');
    },
  };

  return manager;
}
// @AI-End q5Wj3 20261104 DSH
