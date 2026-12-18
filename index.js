// @AI-Begin kF5rW 20261104 DSH
/**
 * Host half of the `dsh-ssh-terminal` bundle.
 *
 * The plugin gives the model fourteen `ssh_*` tools and exposes the same
 * operations as loopback-only HTTP routes under `/api/dsh-ssh-terminal`, which
 * is what the sidebar panel calls. Two transport shapes exist:
 *
 *   - request/response JSON for host management, file browsing and transfers;
 *   - one `text/event-stream` per terminal session, so keystroke output reaches
 *     the browser as it arrives and input goes back over a POST.
 *
 * Everything the bundle owns (SSH connections, PTY sessions, SFTP channels) is
 * released through a single `ctx.effect` teardown, so unloading the row never
 * leaves a remote shell running.
 *
 * @module dsh-ssh-terminal
 */

import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFileService } from './lib/sftp.js';
import {
  renderDir,
  renderExec,
  renderFileOp,
  renderFilePreview,
  renderHosts,
  renderProbe,
  renderSessionOpen,
  renderSessionOutput,
  renderSessions,
  renderTransfer,
  renderWrite,
} from './lib/format.js';
import {
  RequestError,
  guardRoute,
  guessContentType,
  messageOf,
  readJsonBody,
  serveStaticFile,
  sseSend,
  sseStart,
  writeJson,
} from './lib/http.js';
import { createSessionManager } from './lib/session.js';
import { createSshManager } from './lib/ssh.js';
import { createHostStore, resolveHostsFile } from './lib/store.js';

/** Absolute plugin directory, used to serve the vendored terminal assets. */
const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));

/** Plugin name used in logs and in the health payload. */
export const name = 'ssh-terminal';

/** Services required before the tools and routes can mount. */
export const inject = ['tools', 'webServer', 'credentials'];

/** Route prefix shared by every HTTP entry point of this bundle. */
const ROUTES_PREFIX = '/api/dsh-ssh-terminal';

/** Largest accepted JSON request body. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Interval of the SSE heartbeat comment. */
const SSE_PING_MS = 15000;

/** Bundle version reported by the health route. */
const VERSION = (() => {
  try {
    const require = createRequire(import.meta.url);
    const version = require('./package.json').version;
    return typeof version === 'string' && version !== '' ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
})();
// @AI-End kF5rW 20261104 DSH

// @AI-Begin vN8jD 20261104 DSH
/** Resolved option defaults; every key is overridable in cordis.patch.yml. */
const DEFAULTS = {
  hostsFile: '',
  maxSessions: 8,
  bufferBytes: 262144,
  execTimeoutMs: 60000,
  idleMs: 120000,
  maxPreviewBytes: 262144,
  // @AI-Begin Qm3v7 20261217 Claude Code
  trustedAddresses: [],
  // @AI-End Qm3v7 20261217 Claude Code
};

/**
 * Read one trimmed string option.
 * @param value - raw config value.
 * @param fallback - value used for non-strings.
 * @returns the trimmed string.
 */
function stringOption(value, fallback) {
  return typeof value === 'string' ? value.trim() : fallback;
}

/**
 * Read one bounded integer option.
 * @param value - raw config value.
 * @param min - inclusive lower bound.
 * @param max - inclusive upper bound.
 * @param fallback - value used for non-numbers.
 * @returns the bounded integer.
 */
function clampInt(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/**
 * Normalize the raw row config into resolved options.
 * @param config - raw row config from the Loader.
 * @returns the resolved options.
 */
function normalizeConfig(config) {
  const source = typeof config === 'object' && config !== null ? config : {};
  return {
    hostsFile: resolveHostsFile(stringOption(source.hostsFile, DEFAULTS.hostsFile)),
    maxSessions: clampInt(source.maxSessions, 1, 32, DEFAULTS.maxSessions),
    bufferBytes: clampInt(source.bufferBytes, 16384, 4194304, DEFAULTS.bufferBytes),
    execTimeoutMs: clampInt(source.execTimeoutMs, 1000, 600000, DEFAULTS.execTimeoutMs),
    idleMs: clampInt(source.idleMs, 0, 3600000, DEFAULTS.idleMs),
    maxPreviewBytes: clampInt(source.maxPreviewBytes, 4096, 4194304, DEFAULTS.maxPreviewBytes),
    // @AI-Begin Qm3v7 20261217 Claude Code
    trustedAddresses: Array.isArray(source.trustedAddresses)
      ? source.trustedAddresses
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item !== '')
      : [],
    // @AI-End Qm3v7 20261217 Claude Code
  };
}

/**
 * Read one bounded integer query parameter, keeping the fallback when the
 * parameter is absent (an absent value is `null`, not `0`).
 * @param url - parsed request URL.
 * @param key - query parameter name.
 * @param min - inclusive lower bound.
 * @param max - inclusive upper bound.
 * @param fallback - value used when absent or unparsable.
 * @returns the bounded integer.
 */
function intParam(url, key, min, max, fallback) {
  const raw = url.searchParams.get(key);
  if (raw === null) return fallback;
  const trimmed = raw.trim();
  if (trimmed === '') return fallback;
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * Build one object-rooted JSON schema for a tool output.
 * @param properties - schema of each property.
 * @param required - required property names.
 * @returns the schema node.
 */
function outSchema(properties, required = []) {
  return { type: 'object', additionalProperties: false, properties, required };
}

/**
 * Copy the declared fields of one service result.
 *
 * Tool outputs are validated by the runtime with `additionalProperties: false`,
 * so every value a tool returns has to be narrowed to exactly what its schema
 * declares. `pick` also omits absent keys (validation treats them as "missing",
 * which is fine unless the field is required).
 *
 * @param source - value returned by a service (`ssh`, `sessions`, `files`, `store`).
 * @param keys - the field names this tool declares.
 * @returns a new object holding only those fields.
 */
function pick(source, keys) {
  const out = {};
  if (source === null || typeof source !== 'object') return out;
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

/** Declared fields of one connection probe result. */
const PROBE_FIELDS = ['ok', 'message', 'latencyMs', 'serverVersion', 'platform', 'hostname', 'user', 'error'];

/** Declared fields of one `ssh_exec` result. */
const EXEC_FIELDS = ['ok', 'code', 'signal', 'stdout', 'stderr', 'durationMs', 'truncated', 'error', 'errorCode'];

/** Declared fields of one SFTP entry. */
const ENTRY_FIELDS = ['name', 'path', 'type', 'size', 'mode', 'modeText', 'mtime', 'uid', 'gid'];

/** Declared fields of one session snapshot. */
const SNAPSHOT_FIELDS = ['id', 'hostId', 'name', 'cols', 'rows', 'status', 'exitCode', 'pid', 'createdAt', 'cursor'];

/**
 * Narrow one SFTP entry to the declared fields.
 * @param entry - entry from the file service.
 * @returns the narrowed entry.
 */
function pickEntry(entry) {
  return pick(entry, ENTRY_FIELDS);
}

/**
 * Narrow one directory listing (and its entries) to the declared fields.
 * @param result - value from `files.list`.
 * @returns the narrowed listing.
 */
function pickDir(result) {
  const out = pick(result, ['path', 'parent', 'total', 'truncated', 'error']);
  out.entries = Array.isArray(result?.entries) ? result.entries.map(pickEntry) : [];
  return out;
}

/**
 * Narrow one text preview to the declared fields.
 * @param result - value from `files.readText`.
 * @returns the narrowed preview.
 */
function pickPreview(result) {
  return pick(result, ['path', 'size', 'modeText', 'mtime', 'binary', 'encoding', 'offset', 'limit', 'totalLines', 'text', 'truncated', 'error']);
}

/**
 * Narrow one `ssh_exec` result, including the nested truncation flags.
 * @param result - value from `ssh.exec`.
 * @returns the narrowed result.
 */
function pickExec(result) {
  const out = pick(result, EXEC_FIELDS);
  if (result !== null && typeof result === 'object' && result.truncated !== undefined) {
    out.truncated = pick(result.truncated, ['stdout', 'stderr']);
  }
  return out;
}

/**
 * Narrow one session snapshot.
 * @param value - snapshot from the session manager.
 * @returns the narrowed snapshot.
 */
function pickSnapshot(value) {
  return pick(value, SNAPSHOT_FIELDS);
}

/**
 * Sleep one while.
 * @param ms - milliseconds.
 * @returns promise resolved after the delay.
 */
function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/**
 * Resolve one host reference (id or name) into its id.
 * @param state - plugin state.
 * @param ref - id or name from a request or tool call.
 * @param action - verb used by the error message.
 * @returns the host id.
 */
async function hostIdOf(state, ref, action) {
  if (typeof ref !== 'string' || ref.trim() === '') {
    throw new RequestError('缺少主机参数（主机 id 或名称）', 400);
  }
  let host;
  try {
    host = await state.store.get(ref);
  } catch (error) {
    throw new RequestError(messageOf(error), 404);
  }
  return host.id;
}
// @AI-End vN8jD 20261104 DSH

// @AI-Begin bR2xT 20261104 DSH
/**
 * Find one live session snapshot by id.
 * @param state - plugin state.
 * @param id - session id.
 * @returns the snapshot, or undefined.
 */
function sessionOf(state, id) {
  const value = typeof id === 'string' ? id.trim() : '';
  if (value === '') return undefined;
  return state.sessions.list().find((session) => session.id === value);
}

/**
 * Require one live session, throwing the canonical Chinese message.
 * @param state - plugin state.
 * @param id - session id.
 * @param action - verb used by the error message.
 * @returns the snapshot.
 */
function requireSession(state, id, action) {
  const value = typeof id === 'string' ? id.trim() : '';
  if (value === '') throw new RequestError('缺少会话 id（先用 /terminal/open 打开一个会话）', 400);
  const session = sessionOf(state, value);
  if (session === undefined) {
    throw new RequestError('找不到终端会话「' + value + '」。可用 ssh_terminal_list / GET /terminal/sessions 查看当前会话。', 404);
  }
  return session;
}

/**
 * Write one chunk of keystrokes into a session and wait for the shell to settle.
 *
 * Waiting is quiet-based: as soon as the cursor stops moving for 400 ms (and at
 * least 400 ms elapsed) the call returns, so a slow command still trickles out
 * through `ssh_terminal_read` instead of blocking for the whole budget.
 *
 * @param state - plugin state.
 * @param sessionId - live session id.
 * @param text - text to write.
 * @param submit - whether to append Enter.
 * @param waitMs - upper bound of the wait (1–10000 ms).
 * @returns `{ ok, output, cursor, status, exited, exitCode, waitMs, dropped }`.
 */
async function sendAndWait(state, sessionId, text, submit, waitMs) {
  const session = requireSession(state, sessionId, '写入终端');
  const budget = clampInt(waitMs, 1, 10000, 1200);
  const since = session.cursor;
  const written = await state.sessions.write(session.id, submit === true ? text + '\r' : text);
  if (written.ok !== true) {
    return { ok: false, error: written.error === '' ? '写入失败' : written.error, output: '', cursor: since, status: session.status, exited: false };
  }
  const startedAt = Date.now();
  let lastCursor = since;
  let lastChangeAt = startedAt;
  let current = session;
  for (;;) {
    await sleep(120);
    const snapshot = sessionOf(state, session.id);
    if (snapshot === undefined) break;
    current = snapshot;
    if (snapshot.cursor !== lastCursor) {
      lastCursor = snapshot.cursor;
      lastChangeAt = Date.now();
    }
    if (snapshot.status !== 'connected') break;
    if (Date.now() - startedAt >= budget) break;
    if (Date.now() - lastChangeAt >= 400 && Date.now() - startedAt >= 400) break;
  }
  const read = await state.sessions.read(session.id, { since });
  return {
    ok: true,
    output: read.data,
    cursor: read.cursor,
    status: read.status,
    exited: read.exited,
    exitCode: read.exitCode,
    dropped: read.dropped,
    waitMs: Date.now() - startedAt,
  };
}
// @AI-End bR2xT 20261104 DSH

// @AI-Begin cW9mH 20261104 DSH
/** Tool schema of one host reference. */
const HOST_PARAM = { type: 'string', description: '主机 id 或名称（大小写不敏感，见 ssh_list_hosts）' };

/** Tool schema of one server-side path. */
const PATH_PARAM = { type: 'string', description: '远端绝对路径，例如 /var/log/messages' };

/** Tool schema of the optional line offset. */
const OFFSET_PARAM = { type: 'integer', description: '起始行号（从 1 开始，默认 1）' };

/**
 * Build the host-management tools.
 * @param state - plugin state.
 * @returns the tool definitions.
 */
function buildHostTools(state) {
  return [
    {
      name: 'ssh_list_hosts',
      description: '列出已配置的 Linux SSH 主机，每条显示 id、名称、user@host:port、认证方式、是否已配置密码与标签。不会返回密码或私钥内容。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: outSchema({
          hosts: {
            type: 'array',
            items: outSchema({
              id: { type: 'string' },
              name: { type: 'string' },
              host: { type: 'string' },
              port: { type: 'integer' },
              user: { type: 'string' },
              auth: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              note: { type: 'string' },
              passwordConfigured: { type: 'boolean' },
            }, ['id', 'name', 'host', 'user']),
          },
        }, ['hosts']),
        render: (_args, value) => [{ type: 'text', text: renderHosts(value) }],
      },
      isConcurrencySafe: () => true,
      async execute() {
        const rows = await state.store.list();
        return {
          hosts: rows.map((host) => ({
            id: host.id,
            name: host.name,
            host: host.host,
            port: host.port,
            user: host.user,
            auth: host.auth,
            tags: host.tags,
            note: host.note,
            passwordConfigured: host.passwordConfigured,
          })),
        };
      },
    },
    {
      name: 'ssh_test_connection',
      description: '测试一个已配置的 SSH 主机能否连通（建连后执行最轻的命令，返回登录用户、主机名、系统版本、SSH 版本与耗时）。不修改远端任何内容。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host'],
        properties: { host: HOST_PARAM },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          message: { type: 'string' },
          latencyMs: { type: 'integer' },
          serverVersion: { type: 'string' },
          platform: { type: 'string' },
          hostname: { type: 'string' },
          user: { type: 'string' },
          error: { type: 'string' },
        }, ['ok']),
        render: (_args, value) => [{ type: 'text', text: renderProbe(value) }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        const hostId = await hostIdOf(state, args.host, '测试连接');
        return pick(await state.ssh.probe(hostId), PROBE_FIELDS);
      },
    },
  ];
}

/**
 * Build the command-execution tool.
 * @param state - plugin state.
 * @returns the tool definition.
 */
function buildExecTool(state) {
  return {
    name: 'ssh_exec',
    description: '在一个 SSH 主机上执行一条 shell 命令并返回退出码、stdout、stderr（stdout/stderr 各上限 256KB，超出保留首尾）。适合一次性命令（ls、cat、grep、systemctl status 等）；需要交互或保持环境的场景用 ssh_terminal_open + ssh_terminal_send。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['host', 'command'],
      properties: {
        host: HOST_PARAM,
        command: { type: 'string', description: '要执行的 shell 命令（由远端登录 shell 解释，可用管道与重定向）' },
        cwd: { type: 'string', description: '可选工作目录（命令前会拼 cd <cwd> && ）' },
        timeoutMs: { type: 'integer', description: '超时毫秒数（1000–600000，默认取插件配置 60000）' },
      },
    },
    output: {
      schema: outSchema({
        ok: { type: 'boolean' },
        code: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
        signal: { type: 'string' },
        stdout: { type: 'string' },
        stderr: { type: 'string' },
        durationMs: { type: 'integer' },
        truncated: outSchema({ stdout: { type: 'boolean' }, stderr: { type: 'boolean' } }, ['stdout', 'stderr']),
        error: { type: 'string' },
        errorCode: { type: 'string' },
      }, ['ok', 'stdout', 'stderr']),
      render: (_args, value) => [{ type: 'text', text: renderExec(value) }],
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      if (typeof args.command !== 'string' || args.command.trim() === '') {
        throw new Error('command 不能为空');
      }
      const hostId = await hostIdOf(state, args.host, '执行命令');
      return pickExec(await state.ssh.exec(hostId, {
        command: args.command,
        cwd: typeof args.cwd === 'string' ? args.cwd : '',
        timeoutMs: clampInt(args.timeoutMs, 1000, 600000, state.config.execTimeoutMs),
      }));
    },
  };
}
// @AI-End cW9mH 20261104 DSH

// @AI-Begin xP4tB 20261104 DSH
/**
 * Build the four terminal-session tools.
 * @param state - plugin state.
 * @returns the tool definitions.
 */
function buildTerminalTools(state) {
  return [
    {
      name: 'ssh_terminal_open',
      description: '在 SSH 主机上打开一个持久 PTY 终端会话（登录 shell），返回会话 id 与初始输出。会话跨工具调用保留状态（cd、export、正在运行的前台命令）。用完请 ssh_terminal_close。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host'],
        properties: {
          host: HOST_PARAM,
          cols: { type: 'integer', description: '终端列数（20–500，默认 120）' },
          rows: { type: 'integer', description: '终端行数（5–200，默认 32）' },
          name: { type: 'string', description: '可选会话备注名（仅本地展示）' },
        },
      },
      output: {
        schema: outSchema({
          sessionId: { type: 'string' },
          hostId: { type: 'string' },
          name: { type: 'string' },
          cols: { type: 'integer' },
          rows: { type: 'integer' },
          status: { type: 'string' },
          banner: { type: 'string' },
        }, ['sessionId', 'hostId', 'cols', 'rows', 'status']),
        render: (_args, value) => [{ type: 'text', text: renderSessionOpen(value) }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        const hostId = await hostIdOf(state, args.host, '打开终端');
        const snapshot = await state.sessions.open({
          hostId,
          cols: clampInt(args.cols, 20, 500, 120),
          rows: clampInt(args.rows, 5, 200, 32),
          name: typeof args.name === 'string' ? args.name.trim() : '',
        });
        const read = await state.sessions.read(snapshot.id, {});
        return {
          sessionId: snapshot.id,
          hostId: snapshot.hostId,
          name: snapshot.name,
          cols: snapshot.cols,
          rows: snapshot.rows,
          status: snapshot.status,
          banner: read.data,
        };
      },
    },
    {
      name: 'ssh_terminal_send',
      description: '向一个已打开的终端会话写入文本（可选自动回车），并等待命令输出安静下来后返回这段新增输出。等价于在终端里敲命令。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['sessionId', 'text'],
        properties: {
          sessionId: { type: 'string', description: 'ssh_terminal_open 返回的会话 id' },
          text: { type: 'string', description: '要写入的文本（可含 \\n，但通常让 submit 负责回车）' },
          submit: { type: 'boolean', description: '写完是否发送回车（默认 false）' },
          waitMs: { type: 'integer', description: '最多等待输出多久（1–10000 毫秒，默认 1200）' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          output: { type: 'string' },
          cursor: { type: 'integer' },
          status: { type: 'string' },
          exited: { type: 'boolean' },
          exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          waitMs: { type: 'integer' },
          dropped: { type: 'boolean' },
          error: { type: 'string' },
        }, ['ok', 'output', 'cursor']),
        render: (_args, value) => [{ type: 'text', text: renderSessionOutput(value) }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        return sendAndWait(state, args.sessionId, typeof args.text === 'string' ? args.text : '', args.submit === true, args.waitMs);
      },
    },
    {
      name: 'ssh_terminal_read',
      description: '读取终端会话的输出（不写入、不等待）。since 传上一次返回的 cursor 可以只取新增部分；不传则返回最近的一屏缓冲。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['sessionId'],
        properties: {
          sessionId: { type: 'string', description: '会话 id' },
          since: { type: 'integer', description: '上次返回的 cursor（字节游标），省略表示取最近缓冲' },
          maxBytes: { type: 'integer', description: '本次最多返回的字节数（1024–262144，默认 65536）' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          output: { type: 'string' },
          cursor: { type: 'integer' },
          status: { type: 'string' },
          exited: { type: 'boolean' },
          exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          dropped: { type: 'boolean' },
        }, ['ok', 'output', 'cursor', 'status']),
        render: (_args, value) => [{ type: 'text', text: renderSessionOutput(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const session = requireSession(state, args.sessionId, '读取终端输出');
        const since = Number.isFinite(args.since) ? Math.trunc(args.since) : undefined;
        const read = await state.sessions.read(session.id, {
          since,
          maxBytes: clampInt(args.maxBytes, 1024, 262144, 65536),
        });
        return {
          ok: true,
          output: read.data,
          cursor: read.cursor,
          status: read.status,
          exited: read.exited,
          exitCode: read.exitCode,
          dropped: read.dropped,
        };
      },
    },
    {
      name: 'ssh_terminal_close',
      description: '关闭一个终端会话，结束远端 shell。会话缓冲随之丢弃。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['sessionId'],
        properties: { sessionId: { type: 'string', description: '会话 id' } },
      },
      output: {
        schema: outSchema({ ok: { type: 'boolean' }, sessionId: { type: 'string' } }, ['ok', 'sessionId']),
        render: (_args, value) => [{ type: 'text', text: value.ok === true ? '会话 ' + value.sessionId + ' 已关闭。' : '关闭失败。' }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        const session = requireSession(state, args.sessionId, '关闭终端');
        const closed = await state.sessions.close(session.id, 'tool: ssh_terminal_close');
        return { ok: closed.ok !== false, sessionId: session.id };
      },
    },
    {
      name: 'ssh_terminal_list',
      description: '列出当前打开的所有终端会话（会话 id、主机、尺寸、状态、打开时间）。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: outSchema({
          sessions: {
            type: 'array',
            items: outSchema({
              id: { type: 'string' },
              hostId: { type: 'string' },
              name: { type: 'string' },
              cols: { type: 'integer' },
              rows: { type: 'integer' },
              status: { type: 'string' },
              exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
              pid: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
              createdAt: { type: 'integer' },
              cursor: { type: 'integer' },
            }, ['id', 'hostId', 'status']),
          },
        }, ['sessions']),
        render: (_args, value) => [{ type: 'text', text: renderSessions(value) }],
      },
      isConcurrencySafe: () => true,
      async execute() {
        return { sessions: state.sessions.list().map(pickSnapshot) };
      },
    },
  ];
}
// @AI-End xP4tB 20261104 DSH

// @AI-Begin hQ7sL 20261104 DSH
/**
 * Build the file tools: browse, preview, write, transfer and generic file ops.
 * @param state - plugin state.
 * @returns the tool definitions.
 */
function buildFileTools(state) {
  return [
    {
      name: 'ssh_list_dir',
      description: '列出远端目录内容（名称、类型、大小、权限、修改时间），目录在前。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host', 'path'],
        properties: { host: HOST_PARAM, path: PATH_PARAM },
      },
      output: {
        schema: outSchema({
          path: { type: 'string' },
          parent: { type: 'string' },
          total: { type: 'integer' },
          truncated: { type: 'boolean' },
          entries: {
            type: 'array',
            items: outSchema({
              name: { type: 'string' },
              path: { type: 'string' },
              type: { type: 'string' },
              size: { type: 'integer' },
              mode: { type: 'integer' },
              modeText: { type: 'string' },
              mtime: { type: 'integer' },
              uid: { type: 'integer' },
              gid: { type: 'integer' },
            }, ['name', 'path', 'type']),
          },
          error: { type: 'string' },
        }, ['path', 'entries']),
        render: (_args, value) => [{ type: 'text', text: renderDir(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const hostId = await hostIdOf(state, args.host, '列出目录');
        return pickDir(await state.files.list(hostId, args.path));
      },
    },
    {
      name: 'ssh_read_file',
      description: '读取远端文本文件（预览）：自动识别二进制（含 NUL 即判二进制），支持按行偏移与行数上限。二进制文件请改用 ssh_download。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host', 'path'],
        properties: {
          host: HOST_PARAM,
          path: PATH_PARAM,
          offset: OFFSET_PARAM,
          limit: { type: 'integer', description: '最多返回多少行（1–5000，默认 2000）' },
          maxBytes: { type: 'integer', description: '最多读取多少字节（1024–4194304，默认取插件配置 262144）' },
        },
      },
      output: {
        schema: outSchema({
          path: { type: 'string' },
          size: { type: 'integer' },
          modeText: { type: 'string' },
          mtime: { type: 'integer' },
          binary: { type: 'boolean' },
          encoding: { type: 'string' },
          text: { type: 'string' },
          offset: { type: 'integer' },
          limit: { type: 'integer' },
          totalLines: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          truncated: { type: 'boolean' },
          error: { type: 'string' },
        }, ['path', 'binary', 'text']),
        render: (_args, value) => [{ type: 'text', text: renderFilePreview(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const hostId = await hostIdOf(state, args.host, '读取文件');
        return pickPreview(await state.files.readText(hostId, args.path, {
          offset: clampInt(args.offset, 1, 100000000, 1),
          limit: clampInt(args.limit, 1, 5000, 2000),
          maxBytes: clampInt(args.maxBytes, 1024, 4194304, state.config.maxPreviewBytes),
        }));
      },
    },
    {
      name: 'ssh_write_file',
      description: '把文本内容整体写入远端文件（UTF-8，覆盖已有内容；先写临时文件再改名）。这是写操作，必须显式 confirm=true 才会执行。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host', 'path', 'text', 'confirm'],
        properties: {
          host: HOST_PARAM,
          path: PATH_PARAM,
          text: { type: 'string', description: '要写入的完整文件内容' },
          confirm: { type: 'boolean', description: '必须为 true，表示确认要覆盖远端文件' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          path: { type: 'string' },
          size: { type: 'integer' },
          error: { type: 'string' },
        }, ['ok', 'path']),
        render: (_args, value) => [{ type: 'text', text: renderWrite(value) }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        if (args.confirm !== true) {
          throw new Error('写远端文件需要显式确认：把 confirm 设为 true 后重试（会覆盖“' + String(args.path ?? '') + '”的现有内容）。');
        }
        const hostId = await hostIdOf(state, args.host, '写入文件');
        const result = await state.files.writeText(hostId, args.path, typeof args.text === 'string' ? args.text : '');
        if (result.ok !== true) throw new Error(result.error === '' ? '写入失败' : result.error);
        return pick(result, ['ok', 'path', 'size', 'error']);
      },
    },
    {
      name: 'ssh_upload',
      description: '把本机文件上传到远端路径（SFTP）。目标已存在时默认覆盖；覆盖要 overwrite=true 才执行。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host', 'localPath', 'remotePath'],
        properties: {
          host: HOST_PARAM,
          localPath: { type: 'string', description: '本机文件绝对路径' },
          remotePath: { type: 'string', description: '远端目标绝对路径（目录须已存在）' },
          overwrite: { type: 'boolean', description: '目标已存在时是否覆盖（默认 true）' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          bytes: { type: 'integer' },
          remotePath: { type: 'string' },
          error: { type: 'string' },
        }, ['ok']),
        render: (_args, value) => [{ type: 'text', text: renderTransfer(value, 'upload') }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        const hostId = await hostIdOf(state, args.host, '上传文件');
        const result = await state.files.uploadLocal(hostId, args.localPath, args.remotePath, {
          overwrite: args.overwrite !== false,
        });
        if (result.ok !== true) throw new Error(result.error === '' ? '上传失败' : result.error);
        return pick(result, ['ok', 'bytes', 'remotePath', 'error']);
      },
    },
    {
      name: 'ssh_download',
      description: '把远端文件下载到本机路径（SFTP）。本地已存在时默认覆盖；覆盖要 overwrite=true 才执行。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host', 'remotePath', 'localPath'],
        properties: {
          host: HOST_PARAM,
          remotePath: { type: 'string', description: '远端文件绝对路径' },
          localPath: { type: 'string', description: '本机目标绝对路径（父目录须已存在）' },
          overwrite: { type: 'boolean', description: '本地已存在时是否覆盖（默认 true）' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          bytes: { type: 'integer' },
          localPath: { type: 'string' },
          error: { type: 'string' },
        }, ['ok']),
        render: (_args, value) => [{ type: 'text', text: renderTransfer(value, 'download') }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        const hostId = await hostIdOf(state, args.host, '下载文件');
        const result = await state.files.downloadLocal(hostId, args.remotePath, args.localPath, {
          overwrite: args.overwrite !== false,
        });
        if (result.ok !== true) throw new Error(result.error === '' ? '下载失败' : result.error);
        return pick(result, ['ok', 'bytes', 'localPath', 'error']);
      },
    },
    {
      name: 'ssh_file_op',
      description: '远端文件通用操作：op=stat 查看文件属性；op=mkdir 新建目录；op=rename 重命名/移动（需要 to）；op=remove 删除文件或目录（删除需要 confirm=true，目录删除用 recursive=true）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['host', 'op', 'path'],
        properties: {
          host: HOST_PARAM,
          op: { type: 'string', enum: ['stat', 'mkdir', 'rename', 'remove'], description: '操作类型' },
          path: { type: 'string', description: '远端绝对路径（rename 时为源路径）' },
          to: { type: 'string', description: 'op=rename 时的目标绝对路径' },
          recursive: { type: 'boolean', description: 'op=remove 且目标是目录时是否递归删除（默认 false）' },
          confirm: { type: 'boolean', description: 'op=remove 时必须为 true' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          op: { type: 'string' },
          path: { type: 'string' },
          to: { type: 'string' },
          removed: { type: 'integer' },
          entry: outSchema({
            name: { type: 'string' },
            path: { type: 'string' },
            type: { type: 'string' },
            size: { type: 'integer' },
            mode: { type: 'integer' },
            modeText: { type: 'string' },
            mtime: { type: 'integer' },
            uid: { type: 'integer' },
            gid: { type: 'integer' },
          }, ['path', 'type']),
          error: { type: 'string' },
        }, ['ok', 'op']),
        render: (_args, value) => [{ type: 'text', text: renderFileOp(value) }],
      },
      isConcurrencySafe: () => false,
      async execute(args) {
        const op = typeof args.op === 'string' ? args.op : '';
        // 先校验参数与确认位，再去碰主机：参数错时不该先暴露"主机不存在"。
        if (op !== 'stat' && op !== 'mkdir' && op !== 'rename' && op !== 'remove') {
          throw new Error('不支持的 op：' + String(args.op) + '（可选 stat / mkdir / rename / remove）');
        }
        if (op === 'rename' && (typeof args.to !== 'string' || args.to.trim() === '')) {
          throw new Error('op=rename 需要 to（目标绝对路径）');
        }
        if (op === 'remove' && args.confirm !== true) {
          throw new Error('删除远端文件需要显式确认：把 confirm 设为 true 后重试（删除“' + String(args.path ?? '') + '”）。');
        }
        const hostId = await hostIdOf(state, args.host, '文件操作');
        if (op === 'stat') {
          const entry = await state.files.stat(hostId, args.path);
          if (entry !== null && typeof entry === 'object' && typeof entry.error === 'string' && entry.error !== '') {
            throw new Error(entry.error);
          }
          return { ok: true, op, path: args.path, entry: pickEntry(entry) };
        }
        if (op === 'mkdir') {
          const result = await state.files.mkdir(hostId, args.path);
          if (result.ok !== true) throw new Error(result.error === '' ? '创建目录失败' : result.error);
          return { ok: true, op, path: args.path };
        }
        if (op === 'rename') {
          const result = await state.files.rename(hostId, args.path, args.to);
          if (result.ok !== true) throw new Error(result.error === '' ? '重命名失败' : result.error);
          return { ok: true, op, path: args.path, to: args.to };
        }
        const result = await state.files.remove(hostId, args.path, { recursive: args.recursive === true });
        if (result.ok !== true) throw new Error(result.error === '' ? '删除失败' : result.error);
        return { ok: true, op, path: args.path, removed: result.removed };
      },
    },
  ];
}
// @AI-End hQ7sL 20261104 DSH

// @AI-Begin nJ3vG 20261104 DSH
/**
 * Handle `GET /api/dsh-ssh-terminal/health`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleHealth(state, req, res) {
  let hosts = 0;
  try {
    hosts = (await state.store.list()).length;
  } catch {
    hosts = 0;
  }
  writeJson(res, 200, {
    ok: true,
    plugin: name,
    version: VERSION,
    uptimeMs: Date.now() - state.startedAt,
    hosts,
    sessions: state.sessions.list().length,
    connections: state.ssh.size(),
    store: state.config.hostsFile,
    sshAvailable: state.sshAvailable,
    warnings: state.store.warnings,
  });
}

/**
 * Handle `GET /api/dsh-ssh-terminal/hosts`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleListHosts(state, req, res) {
  writeJson(res, 200, { ok: true, hosts: await state.store.list() });
}

/**
 * Handle `POST /api/dsh-ssh-terminal/hosts/save`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleSaveHost(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  try {
    const host = await state.store.save(parsed.body);
    writeJson(res, 200, { ok: true, host });
  } catch (error) {
    writeJson(res, 400, { ok: false, error: messageOf(error) });
  }
}

/**
 * Handle `POST /api/dsh-ssh-terminal/hosts/delete`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleDeleteHost(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const id = typeof parsed.body.id === 'string' ? parsed.body.id : '';
  if (id === '') {
    writeJson(res, 400, { ok: false, error: '请求体需要 { id: string }' });
    return;
  }
  try {
    const result = await state.store.remove(id);
    writeJson(res, 200, { ok: true, id: result.id });
  } catch (error) {
    writeJson(res, 404, { ok: false, error: messageOf(error) });
  }
}

/**
 * Handle `POST /api/dsh-ssh-terminal/hosts/test`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleTestHost(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const hostId = await hostIdOf(state, parsed.body.id, '测试连接');
  const probe = await state.ssh.probe(hostId);
  writeJson(res, 200, { ok: probe.ok === true, ...probe });
}
// @AI-End nJ3vG 20261104 DSH

// @AI-Begin yG6cP 20261104 DSH
/**
 * Handle `POST /api/dsh-ssh-terminal/terminal/open`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleTerminalOpen(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const hostId = await hostIdOf(state, parsed.body.host, '打开终端');
  try {
    const snapshot = await state.sessions.open({
      hostId,
      cols: clampInt(parsed.body.cols, 20, 500, 120),
      rows: clampInt(parsed.body.rows, 5, 200, 32),
      name: typeof parsed.body.name === 'string' ? parsed.body.name.trim() : '',
    });
    const read = await state.sessions.read(snapshot.id, {});
    writeJson(res, 200, { ok: true, session: snapshot, banner: read.data });
  } catch (error) {
    writeJson(res, 409, { ok: false, error: messageOf(error) });
  }
}

/**
 * Handle `POST /api/dsh-ssh-terminal/terminal/input`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleTerminalInput(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const session = requireSession(state, parsed.body.session, '写入终端');
  const data = typeof parsed.body.data === 'string' ? parsed.body.data : '';
  const written = await state.sessions.write(session.id, data);
  if (written.ok !== true) {
    writeJson(res, 409, { ok: false, error: written.error === '' ? '写入失败' : written.error });
    return;
  }
  writeJson(res, 200, { ok: true, bytes: written.bytes });
}

/**
 * Handle `POST /api/dsh-ssh-terminal/terminal/resize`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleTerminalResize(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const session = requireSession(state, parsed.body.session, '调整终端窗口');
  const result = await state.sessions.resize(session.id, parsed.body.cols, parsed.body.rows);
  writeJson(res, 200, { ok: result.ok !== false, cols: result.cols, rows: result.rows });
}

/**
 * Handle `POST /api/dsh-ssh-terminal/terminal/close`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleTerminalClose(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const session = requireSession(state, parsed.body.session, '关闭终端');
  await state.sessions.close(session.id, 'panel: close button');
  writeJson(res, 200, { ok: true });
}

/**
 * Handle `GET /api/dsh-ssh-terminal/terminal/sessions`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleTerminalSessions(state, req, res) {
  writeJson(res, 200, { ok: true, sessions: state.sessions.list() });
}

/**
 * Handle `GET /api/dsh-ssh-terminal/terminal/stream`: one SSE stream per panel
 * terminal. Refreshing the panel reconnects without killing the remote shell;
 * only an explicit close (or the idle reaper) ends a session.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 * @param url - parsed request URL.
 */
async function handleTerminalStream(state, req, res, url) {
  let sessionId = (url.searchParams.get('session') ?? '').trim();
  let session = sessionId === '' ? undefined : sessionOf(state, sessionId);
  if (sessionId !== '' && session === undefined) {
    throw new RequestError('找不到终端会话「' + sessionId + '」（可能已被关闭，刷新面板重新连接即可）', 404);
  }
  if (session === undefined) {
    const hostId = await hostIdOf(state, url.searchParams.get('host'), '打开终端');
    try {
      session = await state.sessions.open({
        hostId,
        cols: intParam(url, 'cols', 20, 500, 120),
        rows: intParam(url, 'rows', 5, 200, 32),
      });
    } catch (error) {
      throw new RequestError(messageOf(error), 409);
    }
    sessionId = session.id;
  }
  sseStart(res, 3000);
  const sinceParam = Number(url.searchParams.get('since'));
  const backlog = await state.sessions.read(sessionId, {
    since: Number.isFinite(sinceParam) && sinceParam > 0 ? Math.trunc(sinceParam) : undefined,
  });
  sseSend(res, 'hello', { session, cursor: backlog.cursor, banner: backlog.data, dropped: backlog.dropped });
  const unsubscribe = state.sessions.subscribe(sessionId, (event) => {
    if (event.type === 'data') {
      sseSend(res, 'data', { data: event.data, cursor: event.cursor });
      return;
    }
    if (event.type === 'exit') {
      sseSend(res, 'exit', { exitCode: event.exitCode ?? null, cursor: event.cursor ?? 0 });
      return;
    }
    if (event.type === 'close') sseSend(res, 'error', { message: '终端会话已关闭' });
  });
  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      // The socket is gone; the close handler below removes the timer.
    }
  }, SSE_PING_MS);
  if (typeof ping.unref === 'function') ping.unref();
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    try {
      unsubscribe();
    } catch {
      // A broken unsubscribe must not keep the timer alive.
    }
  };
  if (typeof req.on === 'function') {
    req.on('close', finish);
    req.on('aborted', finish);
  }
  if (typeof res.on === 'function') res.on('close', finish);
}
// @AI-End yG6cP 20261104 DSH

// @AI-Begin zL5uE 20261104 DSH
/**
 * Handle `GET /api/dsh-ssh-terminal/files/list`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 * @param url - parsed request URL.
 */
async function handleFileList(state, req, res, url) {
  const hostId = await hostIdOf(state, url.searchParams.get('host'), '列出目录');
  const path = url.searchParams.get('path') ?? '';
  const result = await state.files.list(hostId, path);
  if (typeof result.error === 'string' && result.error !== '') {
    writeJson(res, 404, { ok: false, error: result.error, path: result.path ?? path, entries: [] });
    return;
  }
  writeJson(res, 200, { ok: true, ...result });
}

/**
 * Handle `GET /api/dsh-ssh-terminal/files/read`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 * @param url - parsed request URL.
 */
async function handleFileRead(state, req, res, url) {
  const hostId = await hostIdOf(state, url.searchParams.get('host'), '读取文件');
  const path = url.searchParams.get('path') ?? '';
  const result = await state.files.readText(hostId, path, {
    offset: intParam(url, 'offset', 1, 100000000, 1),
    limit: intParam(url, 'limit', 1, 5000, 2000),
    maxBytes: state.config.maxPreviewBytes,
  });
  if (typeof result.error === 'string' && result.error !== '') {
    writeJson(res, 404, { ok: false, error: result.error, path });
    return;
  }
  writeJson(res, 200, { ok: true, ...result });
}

/**
 * Handle `POST /api/dsh-ssh-terminal/files/write`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleFileWrite(state, req, res) {
  const parsed = await readJsonBody(req, 8 * 1024 * 1024);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const hostId = await hostIdOf(state, parsed.body.host, '写入文件');
  const result = await state.files.writeText(hostId, parsed.body.path, typeof parsed.body.text === 'string' ? parsed.body.text : '');
  writeJson(res, result.ok === true ? 200 : 409, result.ok === true ? { ok: true, path: result.path, size: result.size } : { ok: false, error: result.error });
}

/**
 * Handle `GET /api/dsh-ssh-terminal/files/raw`: stream one remote file to the
 * browser (image preview and downloads share this route).
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 * @param url - parsed request URL.
 */
async function handleFileRaw(state, req, res, url) {
  const hostId = await hostIdOf(state, url.searchParams.get('host'), '下载文件');
  const path = url.searchParams.get('path') ?? '';
  const download = url.searchParams.get('download') === '1';
  const opened = await state.files.openReadStream(hostId, path);
  if (opened === null || (typeof opened.error === 'string' && opened.error !== '')) {
    writeJson(res, 404, { ok: false, error: opened?.error ?? '文件不存在' });
    return;
  }
  const fileName = String(path).split('/').pop() ?? 'file';
  res.writeHead(200, {
    'content-type': download ? 'application/octet-stream' : guessContentType(path),
    'content-length': String(opened.size ?? 0),
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-disposition': (download ? 'attachment; ' : 'inline; ') + 'filename*=UTF-8\'\'' + encodeURIComponent(fileName),
  });
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      opened.stream.destroy();
    } catch {
      // Already destroyed.
    }
    try {
      opened.lease.release();
    } catch {
      // Lease already returned.
    }
  };
  opened.stream.on('error', () => {
    release();
    try {
      res.destroy();
    } catch {
      // Socket already gone.
    }
  });
  res.on('close', release);
  opened.stream.pipe(res);
}

/**
 * Handle `POST /api/dsh-ssh-terminal/files/upload`: the request body is the raw
 * file content, `host`/`path` come from the query string.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 * @param url - parsed request URL.
 */
async function handleFileUpload(state, req, res, url) {
  const hostId = await hostIdOf(state, url.searchParams.get('host'), '上传文件');
  const path = url.searchParams.get('path') ?? '';
  const overwrite = url.searchParams.get('overwrite') !== '0';
  const opened = await state.files.openWriteStream(hostId, path, { overwrite });
  if (opened === null || (typeof opened.error === 'string' && opened.error !== '')) {
    writeJson(res, 409, { ok: false, error: opened?.error ?? '无法打开远端文件' });
    return;
  }
  const failure = new Promise((resolve) => {
    opened.stream.on('error', (error) => resolve(error));
    req.on('aborted', () => resolve(new Error('上传被中断')));
  });
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        req.pipe(opened.stream);
        opened.stream.on('close', resolve);
        opened.stream.on('error', reject);
      }),
      failure.then((error) => Promise.reject(error)),
    ]);
    const done = await opened.done;
    if (done.ok !== true) {
      writeJson(res, 409, { ok: false, error: done.error === '' ? '上传失败' : done.error });
      return;
    }
    writeJson(res, 200, { ok: true, path, size: done.size });
  } catch (error) {
    writeJson(res, 409, { ok: false, error: messageOf(error) });
  }
}

/**
 * Handle `POST /api/dsh-ssh-terminal/files/mkdir`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleFileMkdir(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const hostId = await hostIdOf(state, parsed.body.host, '创建目录');
  const result = await state.files.mkdir(hostId, parsed.body.path);
  writeJson(res, result.ok === true ? 200 : 409, result.ok === true ? { ok: true } : { ok: false, error: result.error });
}

/**
 * Handle `POST /api/dsh-ssh-terminal/files/remove`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleFileRemove(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const hostId = await hostIdOf(state, parsed.body.host, '删除文件');
  const result = await state.files.remove(hostId, parsed.body.path, { recursive: parsed.body.recursive === true });
  writeJson(res, result.ok === true ? 200 : 409, result.ok === true ? { ok: true, removed: result.removed } : { ok: false, error: result.error });
}

/**
 * Handle `POST /api/dsh-ssh-terminal/files/rename`.
 * @param state - plugin state.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleFileRename(state, req, res) {
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed.ok !== true) {
    writeJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }
  const hostId = await hostIdOf(state, parsed.body.host, '重命名文件');
  const result = await state.files.rename(hostId, parsed.body.from, parsed.body.to);
  writeJson(res, result.ok === true ? 200 : 409, result.ok === true ? { ok: true } : { ok: false, error: result.error });
}
// @AI-End zL5uE 20261104 DSH

// @AI-Begin jT8nR 20261104 DSH
/** Assets served for the panel's terminal renderer. */
const ASSETS = [
  { name: 'xterm', file: 'xterm.js' },
  { name: 'xterm-css', file: 'xterm.css' },
  { name: 'addon-fit', file: 'addon-fit.js' },
];

/**
 * Build the twenty route registrations of the bundle.
 * @param state - plugin state.
 * @returns `{ name, path, handler }` rows.
 */
function buildRoutes(state) {
  // @AI-Begin Qm3v7 20261217 Claude Code
  const trustedAddresses = state.config.trustedAddresses;
  const rows = [
    { name: 'health', path: ROUTES_PREFIX + '/health', handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res) => handleHealth(state, req, res)) },
    { name: 'hosts', path: ROUTES_PREFIX + '/hosts', handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res) => handleListHosts(state, req, res)) },
    { name: 'hosts-save', path: ROUTES_PREFIX + '/hosts/save', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleSaveHost(state, req, res)) },
    { name: 'hosts-delete', path: ROUTES_PREFIX + '/hosts/delete', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleDeleteHost(state, req, res)) },
    { name: 'hosts-test', path: ROUTES_PREFIX + '/hosts/test', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleTestHost(state, req, res)) },
    { name: 'terminal-open', path: ROUTES_PREFIX + '/terminal/open', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleTerminalOpen(state, req, res)) },
    { name: 'terminal-input', path: ROUTES_PREFIX + '/terminal/input', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleTerminalInput(state, req, res)) },
    { name: 'terminal-resize', path: ROUTES_PREFIX + '/terminal/resize', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleTerminalResize(state, req, res)) },
    { name: 'terminal-close', path: ROUTES_PREFIX + '/terminal/close', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleTerminalClose(state, req, res)) },
    { name: 'terminal-sessions', path: ROUTES_PREFIX + '/terminal/sessions', handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res) => handleTerminalSessions(state, req, res)) },
    { name: 'terminal-stream', path: ROUTES_PREFIX + '/terminal/stream', handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res, url) => handleTerminalStream(state, req, res, url)) },
    { name: 'files-list', path: ROUTES_PREFIX + '/files/list', handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res, url) => handleFileList(state, req, res, url)) },
    { name: 'files-read', path: ROUTES_PREFIX + '/files/read', handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res, url) => handleFileRead(state, req, res, url)) },
    { name: 'files-write', path: ROUTES_PREFIX + '/files/write', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleFileWrite(state, req, res)) },
    { name: 'files-raw', path: ROUTES_PREFIX + '/files/raw', handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res, url) => handleFileRaw(state, req, res, url)) },
    { name: 'files-upload', path: ROUTES_PREFIX + '/files/upload', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res, url) => handleFileUpload(state, req, res, url)) },
    { name: 'files-mkdir', path: ROUTES_PREFIX + '/files/mkdir', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleFileMkdir(state, req, res)) },
    { name: 'files-remove', path: ROUTES_PREFIX + '/files/remove', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleFileRemove(state, req, res)) },
    { name: 'files-rename', path: ROUTES_PREFIX + '/files/rename', handler: guardRoute({ method: 'POST', logger: state.logger, trustedAddresses }, (req, res) => handleFileRename(state, req, res)) },
  ];
  for (const asset of ASSETS) {
    const filePath = normalize(join(PLUGIN_ROOT, 'vendor', 'xterm', asset.file));
    rows.push({
      name: 'asset-' + asset.name,
      path: ROUTES_PREFIX + '/asset/' + asset.file,
      handler: guardRoute({ method: 'GET', logger: state.logger, trustedAddresses }, (req, res) => serveStaticFile(res, filePath, () => {
        writeJson(res, 404, { ok: false, error: '找不到终端资源 ' + asset.file });
      })),
    });
  }
  return rows;
  // @AI-End Qm3v7 20261217 Claude Code
}

/**
 * Mount the bundle: build the stores, register the tools, then the routes, and
 * keep one teardown that closes every remote resource.
 * @param ctx - Host root context.
 * @param config - raw row config from the Loader.
 */
export function apply(ctx, config) {
  const options = normalizeConfig(config);
  const logger = typeof ctx.logger === 'object' && ctx.logger !== null ? ctx.logger : null;
  const credentials = (() => {
    if (typeof ctx.get === 'function') {
      const service = ctx.get('credentials');
      if (service !== undefined && service !== null) return service;
    }
    return ctx.credentials ?? null;
  })();
  const store = createHostStore({
    file: options.hostsFile,
    credentials,
    logger,
  });
  const ssh = createSshManager({
    resolveHost: (hostId) => store.resolve(hostId),
    logger,
    idleMs: options.idleMs,
    execTimeoutMs: options.execTimeoutMs,
  });
  const sessions = createSessionManager({
    ssh,
    logger,
    maxSessions: options.maxSessions,
    bufferBytes: options.bufferBytes,
  });
  const files = createFileService({
    ssh,
    logger,
    maxPreviewBytes: options.maxPreviewBytes,
  });
  const state = {
    startedAt: Date.now(),
    config: options,
    logger,
    store,
    ssh,
    sessions,
    files,
    sshAvailable: true,
  };

  for (const definition of buildHostTools(state)) ctx.tools.register(definition);
  ctx.tools.register(buildExecTool(state));
  for (const definition of buildTerminalTools(state)) ctx.tools.register(definition);
  for (const definition of buildFileTools(state)) ctx.tools.register(definition);

  for (const route of buildRoutes(state)) {
    ctx.effect(
      () => ctx.webServer.register({ kind: 'exact', path: route.path, handler: route.handler }),
      'ssh-terminal: ' + route.name + ' route',
    );
  }

  ctx.effect(() => () => {
    const errors = [];
    const swallow = (task) => {
      try {
        const result = task();
        if (result !== undefined && result !== null && typeof result.catch === 'function') {
          result.catch((error) => {
            if (logger !== null && typeof logger.warn === 'function') {
              logger.warn('dsh-ssh-terminal: 关闭资源失败：' + messageOf(error));
            }
          });
        }
      } catch (error) {
        errors.push(messageOf(error));
      }
    };
    swallow(() => sessions.dispose());
    swallow(() => files.dispose());
    swallow(() => ssh.dispose());
    return () => {
      // Every teardown is fire-and-forget by design: the Host must not block on
      // a slow SSH close. Failures are already logged above.
      for (const message of errors) {
        if (logger !== null && typeof logger.warn === 'function') logger.warn('dsh-ssh-terminal: ' + message);
      }
    };
  }, 'ssh-terminal: remote resources');
}
// @AI-End jT8nR 20261104 DSH

