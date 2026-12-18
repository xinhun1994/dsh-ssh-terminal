// @AI-Begin rB7cK 20261104 DSH
/**
 * HTTP plumbing shared by every route of the `dsh-ssh-terminal` bundle.
 *
 * Everything here is loopback-fenced: the SSH panel and the terminal stream are
 * only reachable from the machine that runs DSH, with a loopback `Host` header
 * and browser same-origin markers. Nothing in this module talks to SSH; the
 * routes own that.
 *
 * @module dsh-ssh-terminal/lib/http
 */

import { createReadStream } from 'node:fs';
import { extname } from 'node:path';

/** Headers of every JSON answer. */
export const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
};

/** A caller-input failure carrying the HTTP status the route should answer with. */
export class RequestError extends Error {
  /**
   * @param message - Chinese, actionable message.
   * @param status - HTTP status code to answer with.
   */
  constructor(message, status = 400) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
  }
}

/**
 * Turn one thrown value into a readable Chinese message.
 * @param error - thrown value.
 * @returns the message.
 */
export function messageOf(error) {
  if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message;
  return String(error);
}

/**
 * Write one JSON response.
 * @param res - Node response.
 * @param status - HTTP status code.
 * @param body - JSON-serializable body.
 */
export function writeJson(res, status, body) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

/**
 * Whether one dotted-quad address belongs to 127/8.
 * @param value - IPv4 literal.
 * @returns true for loopback.
 */
function isIPv4Loopback(value) {
  const parts = value.split('.');
  return parts.length === 4 && parts[0] === '127'
    && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

// @AI-Begin Zk9p4 20261217 Claude Code
/** IPv4-mapped IPv6 前缀（点分形式与十六进制压缩形式都要认）。 */
const IPV4_MAPPED_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

/**
 * IPv4 点分四段转 32 位无符号整数；非法返回 null。
 * @param address - IPv4 literal.
 * @returns the 32-bit unsigned value, or null.
 */
function ipv4ToInt(address) {
  if (typeof address !== 'string') return null;
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (/^\d{1,3}$/.test(part) !== true) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

/**
 * Normalize one source address: trim, drop the `%zone` suffix, lowercase, and
 * turn an IPv4-mapped IPv6 address back into dotted IPv4.
 * @param raw - `req.socket.remoteAddress` or a rule literal.
 * @returns the normalized address; empty string for invalid input.
 */
function normalizeAddress(raw) {
  if (typeof raw !== 'string') return '';
  let address = raw.trim();
  if (address === '') return '';
  const zone = address.indexOf('%');
  if (zone !== -1) address = address.slice(0, zone);
  address = address.toLowerCase();
  const dotted = IPV4_MAPPED_DOTTED.exec(address);
  if (dotted !== null) return dotted[1];
  const hex = IPV4_MAPPED_HEX.exec(address);
  if (hex !== null) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }
  return address;
}

/**
 * Whether one normalized address hits one trusted rule (exact IPv4/IPv6 or
 * IPv4 CIDR). Empty, non-string and invalid rules are ignored (fail closed).
 * @param address - normalized source address.
 * @param rule - configured trusted rule.
 * @returns true on match.
 */
function matchesTrustedRule(address, rule) {
  const value = typeof rule === 'string' ? rule.trim() : '';
  if (value === '' || address === '') return false;
  const slash = value.indexOf('/');
  if (slash === -1) return normalizeAddress(value) === address;
  const network = ipv4ToInt(normalizeAddress(value.slice(0, slash)));
  const source = ipv4ToInt(address);
  const bits = Number(value.slice(slash + 1));
  if (network === null || source === null) return false;
  if (Number.isInteger(bits) !== true || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((network & mask) >>> 0) === ((source & mask) >>> 0);
}

/**
 * Whether one source address matches any configured trusted rule.
 * @param address - normalized source address.
 * @param trustedAddresses - configured rules.
 * @returns true when any rule matches.
 */
function matchesTrustedAddress(address, trustedAddresses) {
  const normalized = normalizeAddress(address);
  if (normalized === '') return false;
  const rules = Array.isArray(trustedAddresses) ? trustedAddresses : [];
  return rules.some((rule) => matchesTrustedRule(normalized, rule));
}

/**
 * Whether one socket address is trusted: loopback or matching trustedAddresses.
 * @param address - `req.socket.remoteAddress`.
 * @param trustedAddresses - configured rules.
 * @returns true when trusted.
 */
function isTrustedAddress(address, trustedAddresses = []) {
  const normalized = normalizeAddress(address);
  if (normalized === '') return false;
  if (isLoopbackAddress(normalized)) return true;
  return matchesTrustedAddress(normalized, trustedAddresses);
}
// @AI-End Zk9p4 20261217 Claude Code

/**
 * Whether one socket address names the loopback range.
 * @param address - `req.socket.remoteAddress`.
 * @returns true for loopback.
 */
// @AI-Begin Zk9p4 20261217 Claude Code
function isLoopbackAddress(address) {
  const normalized = normalizeAddress(address);
  if (normalized === '') return false;
  if (normalized === '::1') return true;
  return isIPv4Loopback(normalized);
}
// @AI-End Zk9p4 20261217 Claude Code

/**
 * Whether one hostname names the loopback authority.
 * @param hostname - URL hostname.
 * @returns true for loopback.
 */
function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  return isIPv4Loopback(hostname);
}

/**
 * Request-level trust fence: trusted socket (loopback or matching
 * `trustedAddresses`) AND a matching `Host` (a non-loopback `Host` is only
 * accepted when the source address matches `trustedAddresses`), plus browser
 * same-origin markers. `X-Forwarded-For` is never trusted.
 * @param req - Node request.
 * @param trustedAddresses - extra trusted source addresses / IPv4 CIDRs.
 * @returns true when the request may enter the plugin routes.
 */
// @AI-Begin Zk9p4 20261217 Claude Code
export function isTrustedRequest(req, trustedAddresses = []) {
  const remoteRaw = req.socket === undefined ? undefined : req.socket.remoteAddress;
  const remote = normalizeAddress(remoteRaw);
  if (!isTrustedAddress(remote, trustedAddresses)) return false;
  const host = req.headers === undefined ? undefined : req.headers.host;
  if (typeof host !== 'string') return false;
  let hostUrl;
  try {
    hostUrl = new URL('http://' + host);
  } catch {
    return false;
  }
  if (!isLoopbackHostname(hostUrl.hostname) && !matchesTrustedAddress(remote, trustedAddresses)) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}
// @AI-End Zk9p4 20261217 Claude Code

/**
 * Parse one request URL, defaulting to a bare origin so a malformed target never
 * throws inside a handler.
 * @param req - Node request.
 * @returns the parsed URL.
 */
export function requestUrl(req) {
  try {
    return new URL(typeof req.url === 'string' ? req.url : '/', 'http://127.0.0.1');
  } catch {
    return new URL('/', 'http://127.0.0.1');
  }
}

/**
 * Read one bounded JSON request body.
 * @param req - Node request.
 * @param limitBytes - largest accepted body.
 * @returns `{ ok: true, body }` or `{ ok: false, status, error }`.
 */
export function readJsonBody(req, limitBytes = 1024 * 1024) {
  return new Promise((resolve) => {
    if (typeof req.on !== 'function') {
      resolve({ ok: false, status: 400, error: '请求体无法读取' });
      return;
    }
    let size = 0;
    let settled = false;
    const chunks = [];
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limitBytes) {
        finish({ ok: false, status: 413, error: '请求体过大（上限 ' + Math.round(limitBytes / 1024) + ' KB）' });
        if (typeof req.destroy === 'function') req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        finish({ ok: false, status: 400, error: '请求体不是合法 JSON' });
        return;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish({ ok: false, status: 400, error: '请求体必须是 JSON 对象' });
        return;
      }
      finish({ ok: true, body: parsed });
    });
    req.on('error', () => finish({ ok: false, status: 400, error: '请求体读取失败' }));
    req.on('aborted', () => finish({ ok: false, status: 400, error: '请求体读取中断' }));
  });
}

/**
 * Wrap one route handler with the loopback fence, the method check and the 500
 * fallback, so a single mistake can never take the web server down.
 * @param options - `{ method, logger, raw }`; `raw` skips the method check for
 *   handlers that answer several methods (the SSE and asset routes do not).
 * @param handler - async handler receiving `(req, res, url)`.
 * @returns the Node request handler.
 */
export function guardRoute(options, handler) {
  const method = options.method;
  const logger = options.logger ?? null;
  // @AI-Begin Zk9p4 20261217 Claude Code
  const trustedAddresses = Array.isArray(options.trustedAddresses) ? options.trustedAddresses : [];
  // @AI-End Zk9p4 20261217 Claude Code
  return async (req, res) => {
    // @AI-Begin Zk9p4 20261217 Claude Code
    if (!isTrustedRequest(req, trustedAddresses)) {
      writeJson(res, 403, { ok: false, error: '仅允许本机回环访问（127.0.0.1 / localhost）或已配置的 trustedAddresses 白名单来源' });
      return;
    }
    // @AI-End Zk9p4 20261217 Claude Code
    if (options.raw !== true && req.method !== method) {
      writeJson(res, 405, { ok: false, error: '方法不允许：' + String(req.method) + '，请改用 ' + method });
      return;
    }
    try {
      await handler(req, res, requestUrl(req));
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 500;
      if (logger !== null && typeof logger.warn === 'function') {
        logger.warn('dsh-ssh-terminal: ' + method + ' ' + String(req.url) + ' 失败：' + messageOf(error));
      }
      try {
        if (res.writableEnded !== true) writeJson(res, status, { ok: false, error: messageOf(error) });
      } catch {
        // The socket may already be gone.
      }
    }
  };
}

/**
 * Start one Server-Sent-Events response: headers, an optional retry hint and an
 * immediate flush so the browser fires `open` before the first real event.
 * @param res - Node response.
 * @param retryMs - reconnection delay hint for `EventSource`.
 */
export function sseStart(res, retryMs = 3000) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'referrer-policy': 'no-referrer',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write('retry: ' + retryMs + '\n\n');
}

/**
 * Write one SSE frame.
 * @param res - Node response.
 * @param event - event name (`hello`, `data`, `exit`, `error`).
 * @param payload - JSON-serializable payload.
 * @returns true when the frame was written.
 */
export function sseSend(res, event, payload) {
  try {
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n');
    return true;
  } catch {
    return false;
  }
}

/** Extensions served inline (everything else downloads as octet-stream). */
const INLINE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
};

/**
 * Guess one inline content type from a path.
 * @param path - remote or local path.
 * @returns the content type, or `application/octet-stream`.
 */
export function guessContentType(path) {
  const ext = extname(String(path ?? '')).toLowerCase();
  return INLINE_TYPES[ext] ?? 'application/octet-stream';
}

/** Content types of the vendored terminal assets. */
const ASSET_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

/**
 * Stream one local file (the vendored xterm assets) with a long cache header.
 * @param res - Node response.
 * @param filePath - absolute path of the asset.
 * @param notFound - called when the file cannot be read.
 * @returns promise that settles when the stream finished or failed.
 */
export function serveStaticFile(res, filePath, notFound) {
  return new Promise((resolve) => {
    let stream;
    try {
      stream = createReadStream(filePath);
    } catch {
      notFound();
      resolve();
      return;
    }
    let answered = false;
    stream.on('error', () => {
      if (answered) {
        resolve();
        return;
      }
      answered = true;
      notFound();
      resolve();
    });
    stream.on('open', () => {
      answered = true;
      res.writeHead(200, {
        'content-type': ASSET_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'public, max-age=86400',
        'referrer-policy': 'no-referrer',
      });
      stream.pipe(res);
    });
    stream.on('close', () => resolve());
  });
}
// @AI-End rB7cK 20261104 DSH
