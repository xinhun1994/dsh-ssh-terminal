// @AI-Begin tD3nY 20261104 DSH
/**
 * Host-list persistence for the `dsh-ssh-terminal` bundle.
 *
 * The JSON file on disk holds host metadata only: name, address, port, user,
 * authentication *kind*, key path, tags and a note. Passwords and private-key
 * passphrases never reach it — they live in the Host `credentials` service under
 * `DSH_SSH_<ID>_PASSWORD` / `DSH_SSH_<ID>_PASSPHRASE`, and every read path that
 * feeds the panel or a tool call gets the sanitized record instead.
 *
 * A store file that cannot be parsed is moved aside as
 * `<name>.corrupt-<ts>.json` and rebuilt empty, so a half-written file can never
 * make the plugin unusable.
 *
 * @module dsh-ssh-terminal/lib/store
 */

import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** Schema version written into the store file. */
export const STORE_VERSION = 1;

/** Accepted authentication kinds. */
export const AUTH_KINDS = ['password', 'key', 'agent'];

/** DSH home used when the environment does not override it. */
function dshHome() {
  const fromEnv = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
  return fromEnv === '' ? join(homedir(), '.dsh') : fromEnv;
}

/**
 * Resolve the host-list path: an explicit config value wins, otherwise
 * `<DSH_HOME>/dsh-ssh-terminal/hosts.json`.
 * @param configured - raw `hostsFile` option.
 * @returns the absolute path.
 */
export function resolveHostsFile(configured) {
  const value = typeof configured === 'string' ? configured.trim() : '';
  if (value !== '') return isAbsolute(value) ? value : resolve(value);
  return join(dshHome(), 'dsh-ssh-terminal', 'hosts.json');
}

/**
 * The legacy single-file host list a previous tool may have written
 * (`<DSH_HOME>/dsh-ssh.json`), used only for a one-time import.
 * @returns the absolute path.
 */
export function resolveLegacyFile() {
  return join(dshHome(), 'dsh-ssh.json');
}

/**
 * Derive the credential name of one host secret.
 * @param id - host id, e.g. `h1a2b3c4`.
 * @param kind - `PASSWORD` or `PASSPHRASE`.
 * @returns the credential reference.
 */
export function credentialRef(id, kind) {
  return 'DSH_SSH_' + String(id ?? '').toUpperCase() + '_' + kind;
}

/**
 * Whether one value is a plain object (not null, not an array).
 * @param value - candidate value.
 * @returns true for plain objects.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Normalize the many shapes `credentials.resolve` may return.
 * @param resolved - value returned by the credential service.
 * @returns `{ present, value, source }`.
 */
function resolvedSecret(resolved) {
  if (resolved === undefined || resolved === null) return { present: false, value: '', source: 'none' };
  if (typeof resolved === 'string') return { present: resolved !== '', value: resolved, source: 'stored' };
  if (typeof resolved !== 'object') return { present: false, value: '', source: 'none' };
  let value = '';
  if (typeof resolved.value === 'string') value = resolved.value;
  else if (typeof resolved.secret === 'string') value = resolved.secret;
  else if (typeof resolved.password === 'string') value = resolved.password;
  const source = typeof resolved.source === 'string' && resolved.source !== '' ? resolved.source : 'stored';
  return { present: value !== '', value, source };
}

/**
 * Build one host id: `h` plus eight hex characters.
 * @param seed - name/address pair mixed into the hash so ids stay stable-looking.
 * @returns the id.
 */
function makeHostId(seed) {
  const digest = createHash('sha1').update(seed + ':' + randomBytes(6).toString('hex')).digest('hex');
  return 'h' + digest.slice(0, 8);
}

/**
 * Normalize one tag list.
 * @param value - raw tags (array or comma-separated string).
 * @returns at most eight trimmed tags.
 */
function normalizeTags(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string' ? value.split(',') : [];
  const seen = new Set();
  const tags = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const tag = item.trim();
    if (tag === '' || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag.slice(0, 24));
    if (tags.length >= 8) break;
  }
  return tags;
}

/**
 * Normalize a port, defaulting to 22.
 * @param value - raw port.
 * @returns the port within 1–65535.
 */
function normalizePort(value) {
  const port = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 22;
  return port;
}

/**
 * Validate + normalize one save request into a stored record.
 * @param input - raw request body.
 * @param existing - the record being edited, when the id is known.
 * @returns the normalized record (without secrets).
 * @throws Error with a Chinese, actionable message.
 */
function normalizeHostInput(input, existing) {
  if (!isPlainObject(input)) throw new Error('主机信息必须是 JSON 对象');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const host = typeof input.host === 'string' ? input.host.trim() : '';
  const user = typeof input.user === 'string' ? input.user.trim() : '';
  if (name === '') throw new Error('主机名称不能为空');
  if (name.length > 64) throw new Error('主机名称最长 64 个字符');
  if (host === '') throw new Error('主机地址不能为空');
  if (/[\s/\\]/.test(host)) throw new Error('主机地址不能包含空格或路径分隔符');
  if (user === '') throw new Error('用户名不能为空');
  if (user.length > 64) throw new Error('用户名最长 64 个字符');
  const authRaw = typeof input.auth === 'string' ? input.auth.trim().toLowerCase() : '';
  const auth = AUTH_KINDS.includes(authRaw) ? authRaw : existing?.auth ?? 'password';
  const keyPath = typeof input.keyPath === 'string' ? input.keyPath.trim() : existing?.keyPath ?? '';
  if (auth === 'key' && keyPath === '') throw new Error('认证方式为「私钥」时必须填写私钥路径');
  const note = typeof input.note === 'string' ? input.note.slice(0, 200) : existing?.note ?? '';
  const now = Date.now();
  return {
    id: existing?.id ?? makeHostId(host + '/' + user + '/' + name),
    name,
    host,
    port: normalizePort(input.port ?? existing?.port ?? 22),
    user,
    auth,
    keyPath: auth === 'key' ? keyPath : '',
    tags: normalizeTags(input.tags ?? existing?.tags ?? []),
    note,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/**
 * Project one stored record onto its sanitized public shape.
 * @param record - stored record.
 * @param secrets - `{ passwordConfigured, passphraseConfigured }`.
 * @returns the public host.
 */
function toPublic(record, secrets) {
  return {
    id: record.id,
    name: record.name,
    host: record.host,
    port: record.port,
    user: record.user,
    auth: record.auth,
    keyPath: record.keyPath,
    tags: record.tags.slice(),
    note: record.note,
    passwordConfigured: secrets.passwordConfigured === true,
    passphraseConfigured: secrets.passphraseConfigured === true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/**
 * Resolve one reference (id first, then case-insensitive unique name).
 * @param hosts - stored records.
 * @param ref - id or name.
 * @returns the matching record, or undefined.
 */
function findHost(hosts, ref) {
  const value = typeof ref === 'string' ? ref.trim() : '';
  if (value === '') return undefined;
  const byId = hosts.find((row) => row.id === value);
  if (byId !== undefined) return byId;
  const lower = value.toLowerCase();
  return hosts.find((row) => row.name.toLowerCase() === lower);
}

/**
 * Create the host store.
 *
 * @param options - `{ file, legacyFile, credentials, logger }`.
 *   `credentials` may be null (tests, or a Host without the service); secrets
 *   then live in memory for the lifetime of the process.
 * @returns the store.
 */
export function createHostStore(options = {}) {
  const file = resolveHostsFile(options.file);
  const legacyFile = typeof options.legacyFile === 'string' && options.legacyFile.trim() !== ''
    ? options.legacyFile.trim()
    : resolveLegacyFile();
  const credentials = isPlainObject(options.credentials) || typeof options.credentials === 'object'
    ? options.credentials ?? null
    : null;
  const logger = options.logger ?? null;
  const memorySecrets = new Map();
  /** @type {{ version: number, hosts: Array<object> }} */
  let state = { version: STORE_VERSION, hosts: [] };
  let loaded = false;
  const warnings = [];
  let lock = Promise.resolve();

  /**
   * Serialize every read-modify-write so two panel actions cannot interleave.
   * @param task - work to run under the lock.
   * @returns the task's result.
   */
  function withLock(task) {
    const run = lock.then(task, task);
    lock = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Emit one warning without throwing: a broken file must not unmount the plugin.
   * @param message - Chinese message.
   */
  function warn(message) {
    warnings.push(message);
    if (warnings.length > 20) warnings.shift();
    if (logger !== null && typeof logger.warn === 'function') logger.warn('dsh-ssh-terminal: ' + message);
  }

  /**
   * Read one secret from the credential service (or the memory fallback).
   * @param ref - credential reference.
   * @returns `{ present, value, source }`.
   */
  async function readSecret(ref) {
    if (credentials !== null && typeof credentials.resolve === 'function') {
      try {
        return resolvedSecret(await credentials.resolve(ref));
      } catch (error) {
        warn('读取凭据 ' + ref + ' 失败：' + (error instanceof Error ? error.message : String(error)));
        return { present: false, value: '', source: 'none' };
      }
    }
    const value = memorySecrets.get(ref);
    return typeof value === 'string' && value !== ''
      ? { present: true, value, source: 'memory' }
      : { present: false, value: '', source: 'none' };
  }

  /**
   * Write one secret, or clear it when the value is empty.
   * @param ref - credential reference.
   * @param value - secret value.
   */
  async function writeSecret(ref, value) {
    if (credentials !== null && typeof credentials.set === 'function') {
      await credentials.set(ref, value);
      return;
    }
    if (value === '') memorySecrets.delete(ref);
    else memorySecrets.set(ref, value);
  }

  /**
   * Clear one secret, tolerating every credential-service shape.
   * @param ref - credential reference.
   */
  async function clearSecret(ref) {
    memorySecrets.delete(ref);
    if (credentials === null) return;
    try {
      if (typeof credentials.unset === 'function') await credentials.unset(ref);
      else if (typeof credentials.delete === 'function') await credentials.delete(ref);
      else if (typeof credentials.set === 'function') await credentials.set(ref, '');
    } catch {
      // Clearing a missing secret is not an error.
    }
  }

  /**
   * Read and parse the store file, importing the legacy list on first run.
   */
  async function load() {
    if (loaded) return;
    loaded = true;
    let raw;
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
        await importLegacy();
        return;
      }
      warn('读取主机清单失败：' + (error instanceof Error ? error.message : String(error)));
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      const hosts = Array.isArray(parsed?.hosts) ? parsed.hosts : [];
      state = {
        version: STORE_VERSION,
        hosts: hosts.filter((row) => isPlainObject(row) && typeof row.id === 'string' && typeof row.host === 'string')
          .map((row) => ({
            id: row.id,
            name: typeof row.name === 'string' && row.name !== '' ? row.name : row.host,
            host: row.host,
            port: normalizePort(row.port),
            user: typeof row.user === 'string' ? row.user : 'root',
            auth: AUTH_KINDS.includes(row.auth) ? row.auth : 'password',
            keyPath: typeof row.keyPath === 'string' ? row.keyPath : '',
            tags: normalizeTags(row.tags),
            note: typeof row.note === 'string' ? row.note : '',
            createdAt: Number.isFinite(row.createdAt) ? row.createdAt : Date.now(),
            updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : Date.now(),
          })),
      };
    } catch {
      const backup = file + '.corrupt-' + Date.now() + '.json';
      try {
        await rename(file, backup);
        warn('主机清单已损坏，已备份到 ' + backup + ' 并重建空清单');
      } catch {
        warn('主机清单已损坏且无法备份，已按空清单启动');
      }
      state = { version: STORE_VERSION, hosts: [] };
    }
  }

  /**
   * One-time import of `<DSH_HOME>/dsh-ssh.json` written by an earlier tool.
   * The legacy file is left untouched; passwords move into the credential store.
   */
  async function importLegacy() {
    let raw;
    try {
      raw = await readFile(legacyFile, 'utf8');
    } catch {
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      warn('发现旧版主机文件 ' + legacyFile + '，但内容不是合法 JSON，已跳过导入');
      return;
    }
    const rows = Array.isArray(parsed?.hosts) ? parsed.hosts : [];
    if (rows.length === 0) return;
    const imported = [];
    for (const row of rows) {
      if (!isPlainObject(row)) continue;
      const host = typeof row.host === 'string' ? row.host.trim() : '';
      if (host === '') continue;
      const authBox = isPlainObject(row.auth) ? row.auth : {};
      const kindRaw = typeof authBox.kind === 'string' ? authBox.kind.toLowerCase() : 'password';
      const auth = AUTH_KINDS.includes(kindRaw) ? kindRaw : 'password';
      const password = typeof authBox.password === 'string' ? authBox.password : '';
      const keyPath = typeof authBox.keyPath === 'string' ? authBox.keyPath : '';
      const record = normalizeHostInput({
        name: typeof row.alias === 'string' && row.alias.trim() !== ''
          ? row.alias
          : typeof row.name === 'string' && row.name.trim() !== '' ? row.name : host,
        host,
        port: row.port,
        user: typeof row.user === 'string' ? row.user : 'root',
        auth: auth === 'key' && keyPath !== '' ? 'key' : 'password',
        keyPath,
        tags: row.tags,
        note: typeof row.note === 'string' ? row.note : '',
      }, undefined);
      imported.push(record);
      if (password !== '') await writeSecret(credentialRef(record.id, 'PASSWORD'), password);
    }
    if (imported.length === 0) return;
    state = { version: STORE_VERSION, hosts: imported };
    await persist();
    warn('已从旧版 ' + legacyFile + ' 导入 ' + imported.length + ' 个主机（原文件未改动）');
  }

  /**
   * Write the current state atomically (temp file in the same directory, then
   * rename) with POSIX 600 permissions.
   */
  async function persist() {
    const body = JSON.stringify({ version: STORE_VERSION, hosts: state.hosts }, null, 2) + '\n';
    await mkdir(dirname(file), { recursive: true });
    const temp = join(dirname(file), '.hosts-' + randomBytes(4).toString('hex') + '.tmp');
    await writeFile(temp, body, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, file);
    if (process.platform !== 'win32') {
      try {
        await chmod(file, 0o600);
      } catch {
        // A filesystem without POSIX modes keeps the umask default.
      }
    }
  }

  /**
   * Load one record by reference, throwing the canonical Chinese message.
   * @param ref - id or name.
   * @param action - verb shown in the error message.
   * @returns the stored record.
   */
  async function requireRecord(ref, action) {
    await load();
    const record = findHost(state.hosts, ref);
    if (record === undefined) {
      const shown = typeof ref === 'string' && ref.trim() !== '' ? ref.trim() : '(空)';
      throw new Error('找不到主机「' + shown + '」。请先在侧栏 SSH 终端面板的「主机」页添加，或检查名称/ID 是否正确（' + action + '）。');
    }
    return record;
  }

  /**
   * Read both secrets of one record into their configured flags.
   * @param record - stored record.
   * @returns `{ passwordConfigured, passphraseConfigured }`.
   */
  async function secretFlags(record) {
    const password = await readSecret(credentialRef(record.id, 'PASSWORD'));
    const passphrase = await readSecret(credentialRef(record.id, 'PASSPHRASE'));
    return { passwordConfigured: password.present, passphraseConfigured: passphrase.present };
  }

  return {
    /** Absolute path of the host list. */
    get file() {
      return file;
    },

    /** Path of the legacy file consulted once on first run. */
    get legacyFile() {
      return legacyFile;
    },

    /** Non-fatal problems collected so far (health route surfaces them). */
    get warnings() {
      return warnings.slice();
    },

    /**
     * List every host in a sanitized shape.
     * @returns the public hosts.
     */
    async list() {
      await load();
      const rows = [];
      for (const record of state.hosts) {
        rows.push(toPublic(record, await secretFlags(record)));
      }
      return rows;
    },

    /**
     * Resolve one host reference to its stored record (still secret-free).
     * @param ref - id or name.
     * @returns the stored record projected as public.
     */
    async get(ref) {
      const record = await requireRecord(ref, '读取主机');
      return toPublic(record, await secretFlags(record));
    },

    /**
     * Resolve everything the SSH manager needs to open a connection.
     * @param ref - id or name.
     * @returns `{ hostId, name, host, port, username, password?, privateKey?, passphrase?, readyTimeout? }`.
     */
    async resolve(ref) {
      const record = await requireRecord(ref, '建立连接');
      const target = {
        hostId: record.id,
        name: record.name,
        host: record.host,
        port: record.port,
        username: record.user,
        auth: record.auth,
      };
      if (record.auth === 'password') {
        const secret = await readSecret(credentialRef(record.id, 'PASSWORD'));
        if (!secret.present) {
          throw new Error('主机「' + record.name + '」还没有配置密码。请在侧栏 SSH 终端面板的「主机」页编辑它并填写密码。');
        }
        target.password = secret.value;
        return target;
      }
      if (record.auth === 'key') {
        if (record.keyPath === '') {
          throw new Error('主机「' + record.name + '」的认证方式是私钥，但没有填写私钥路径。');
        }
        let privateKey;
        try {
          privateKey = await readFile(record.keyPath);
        } catch (error) {
          throw new Error('读取私钥 ' + record.keyPath + ' 失败：' + (error instanceof Error ? error.message : String(error)));
        }
        target.privateKey = privateKey;
        const passphrase = await readSecret(credentialRef(record.id, 'PASSPHRASE'));
        if (passphrase.present) target.passphrase = passphrase.value;
        return target;
      }
      const agentSocket = typeof process.env.SSH_AUTH_SOCK === 'string' ? process.env.SSH_AUTH_SOCK.trim() : '';
      if (agentSocket === '') {
        throw new Error('认证方式是 ssh-agent，但当前环境没有 SSH_AUTH_SOCK。请改用密码或私钥认证。');
      }
      target.agent = agentSocket;
      return target;
    },

    /**
     * Create or update one host.
     * @param input - request body (`id` empty creates a new host).
     * @returns the saved public host.
     */
    async save(input) {
      return withLock(async () => {
        await load();
        const id = typeof input?.id === 'string' ? input.id.trim() : '';
        const existing = id === '' ? undefined : findHost(state.hosts, id);
        if (id !== '' && existing === undefined) throw new Error('找不到要修改的主机（id=' + id + '）');
        const record = normalizeHostInput(input, existing);
        const duplicate = state.hosts.find((row) => row.id !== record.id && row.name.toLowerCase() === record.name.toLowerCase());
        if (duplicate !== undefined) throw new Error('主机名称「' + record.name + '」已被占用，请换一个');
        if (existing === undefined) state.hosts.push(record);
        else state.hosts = state.hosts.map((row) => (row.id === record.id ? record : row));
        if (typeof input?.password === 'string' && input.password !== '') {
          await writeSecret(credentialRef(record.id, 'PASSWORD'), input.password);
        }
        if (typeof input?.passphrase === 'string' && input.passphrase !== '') {
          await writeSecret(credentialRef(record.id, 'PASSPHRASE'), input.passphrase);
        }
        if (input?.clearPassword === true) await clearSecret(credentialRef(record.id, 'PASSWORD'));
        if (input?.clearPassphrase === true) await clearSecret(credentialRef(record.id, 'PASSPHRASE'));
        await persist();
        return toPublic(record, await secretFlags(record));
      });
    },

    /**
     * Delete one host and every secret attached to it.
     * @param ref - id or name.
     * @returns `{ ok: true, id }`.
     */
    async remove(ref) {
      return withLock(async () => {
        const record = await requireRecord(ref, '删除主机');
        state.hosts = state.hosts.filter((row) => row.id !== record.id);
        await clearSecret(credentialRef(record.id, 'PASSWORD'));
        await clearSecret(credentialRef(record.id, 'PASSPHRASE'));
        await persist();
        return { ok: true, id: record.id, name: record.name };
      });
    },

    /**
     * Report how one host's password is configured, without the value.
     * @param ref - id or name.
     * @returns `{ configured, source, writable }`.
     */
    async passwordStatus(ref) {
      const record = await requireRecord(ref, '查询凭据状态');
      const secret = await readSecret(credentialRef(record.id, 'PASSWORD'));
      return {
        configured: secret.present,
        source: secret.source,
        writable: credentials !== null && typeof credentials.set === 'function',
      };
    },

    /** Force the next call to re-read the file (the panel's refresh-after-import). */
    invalidate() {
      loaded = false;
    },
  };
}
// @AI-End tD3nY 20261104 DSH
