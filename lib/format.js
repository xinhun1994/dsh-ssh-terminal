// @AI-Begin pM6wQ 20261104 DSH
/**
 * Model-facing text rendering for the `ssh_*` tools.
 *
 * The tools return structured values (they are what the panel and the tests
 * consume); these helpers turn those values into the compact Chinese text the
 * model reads, so every tool renders the same way and stays easy to scan.
 *
 * @module dsh-ssh-terminal/lib/format
 */

/**
 * Format a byte count for humans.
 * @param value - byte count.
 * @returns e.g. `12 B`, `1.5 KB`, `3.2 MB`.
 */
export function formatBytes(value) {
  const bytes = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

/**
 * Format a duration for humans.
 * @param value - milliseconds.
 * @returns e.g. `18 ms`, `1.2 s`, `2 分 3 秒`.
 */
export function formatDuration(value) {
  const ms = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + ' s';
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return minutes + ' 分 ' + seconds + ' 秒';
}

/**
 * Format one epoch timestamp as `YYYY-MM-DD HH:mm:ss` in local time.
 * @param value - epoch milliseconds.
 * @returns the formatted timestamp, or `-` for a missing value.
 */
export function formatTime(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '-';
  const date = new Date(value);
  const pad = (part) => String(part).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

/**
 * Shorten one command/output line so a single line never dominates the result.
 * @param value - raw text.
 * @param max - maximum characters.
 * @returns the clipped text.
 */
function clip(value, max) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  if (text.length <= max) return text;
  return text.slice(0, max) + '…（已截断，共 ' + text.length + ' 字符）';
}

/**
 * Render the host list.
 * @param value - `{ hosts }`.
 * @returns the text block.
 */
export function renderHosts(value) {
  const hosts = Array.isArray(value?.hosts) ? value.hosts : [];
  if (hosts.length === 0) {
    return '还没有配置任何 SSH 主机。请让用户在侧栏「SSH 终端」面板的「主机」页添加主机（地址/端口/用户名/密码或私钥）。';
  }
  const lines = ['已配置 ' + hosts.length + ' 个 SSH 主机：'];
  for (const host of hosts) {
    const auth = host.auth === 'key' ? '私钥' : host.auth === 'agent' ? 'ssh-agent' : '密码';
    const secret = host.auth === 'key'
      ? ''
      : host.passwordConfigured === true ? '（密码已配置）' : '（未配置密码）';
    const tags = Array.isArray(host.tags) && host.tags.length > 0 ? ' [' + host.tags.join(', ') + ']' : '';
    lines.push('- ' + host.name + '（' + host.id + '）: ' + host.user + '@' + host.host + ':' + host.port
      + ' · 认证 ' + auth + secret + tags);
    if (typeof host.note === 'string' && host.note !== '') lines.push('  备注：' + host.note);
  }
  return lines.join('\n');
}

/**
 * Render one connection probe.
 * @param value - probe result.
 * @returns the text block.
 */
export function renderProbe(value) {
  if (value?.ok !== true) return '连接失败：' + (value?.message ?? '未知原因');
  const rows = [
    '连接成功（' + formatDuration(value.latencyMs) + '）：' + (value.user || '?') + '@' + (value.hostname || '?'),
  ];
  if (typeof value.platform === 'string' && value.platform !== '') rows.push('系统：' + value.platform);
  if (typeof value.serverVersion === 'string' && value.serverVersion !== '') rows.push('SSH：' + value.serverVersion);
  return rows.join('\n');
}

/**
 * Render one `ssh_exec` result.
 * @param value - exec result.
 * @returns the text block.
 */
export function renderExec(value) {
  const rows = [];
  const head = value?.ok === true
    ? '命令执行成功（退出码 0，耗时 ' + formatDuration(value.durationMs) + '）'
    : '命令执行失败（退出码 ' + (value?.code === null ? '空' : value?.code) + '，耗时 ' + formatDuration(value?.durationMs) + '）';
  rows.push(head);
  if (typeof value?.error === 'string' && value.error !== '') rows.push('错误：' + value.error);
  if (typeof value?.stdout === 'string' && value.stdout !== '') {
    rows.push('--- stdout ---');
    rows.push(value.stdout.replace(/\s+$/, ''));
  }
  if (typeof value?.stderr === 'string' && value.stderr !== '') {
    rows.push('--- stderr ---');
    rows.push(value.stderr.replace(/\s+$/, ''));
  }
  if ((typeof value?.stdout !== 'string' || value.stdout === '') && (typeof value?.stderr !== 'string' || value.stderr === '')) {
    rows.push('（没有任何输出）');
  }
  const truncated = value?.truncated ?? {};
  if (truncated.stdout === true || truncated.stderr === true) rows.push('注意：输出超过 256 KB，只保留了首尾部分。');
  return rows.join('\n');
}

/**
 * Render one opened terminal session.
 * @param value - `{ sessionId, hostId, name, cols, rows, status, banner }`.
 * @returns the text block.
 */
export function renderSessionOpen(value) {
  const rows = [
    '已打开终端会话 ' + (value?.sessionId ?? '?') + '（主机 ' + (value?.hostId ?? '?') + '，' + (value?.cols ?? 0) + '×' + (value?.rows ?? 0) + '，状态 ' + (value?.status ?? '?') + '）',
    '用 ssh_terminal_send 发送命令（提交回车传 submit=true），用 ssh_terminal_read 读后续输出，用完 ssh_terminal_close 关闭。',
  ];
  if (typeof value?.banner === 'string' && value.banner.trim() !== '') {
    rows.push('--- 初始输出 ---');
    rows.push(clip(value.banner.replace(/\s+$/, ''), 4000));
  }
  return rows.join('\n');
}

/**
 * Render one terminal send/read result.
 * @param value - `{ ok, output, cursor, status, exited, waitMs }`.
 * @returns the text block.
 */
export function renderSessionOutput(value) {
  const rows = [];
  if (value?.ok === false) return '写入失败：' + (value?.error ?? '未知原因');
  const status = value?.exited === true ? '会话已退出' : '会话状态 ' + (value?.status ?? '?');
  rows.push(status + '，游标 ' + (value?.cursor ?? 0) + (typeof value?.waitMs === 'number' ? '，等待 ' + formatDuration(value.waitMs) : ''));
  const output = typeof value?.output === 'string' ? value.output : '';
  if (output === '') {
    rows.push('（这段时间没有新输出）');
  } else {
    rows.push('--- 新输出 ---');
    rows.push(clip(output.replace(/\s+$/, ''), 12000));
  }
  if (typeof value?.exitCode === 'number') rows.push('退出码：' + value.exitCode);
  if (value?.dropped === true) rows.push('注意：游标太旧，中间有输出已被缓冲丢弃。');
  return rows.join('\n');
}

/**
 * Render the session list.
 * @param value - `{ sessions }`.
 * @returns the text block.
 */
export function renderSessions(value) {
  const sessions = Array.isArray(value?.sessions) ? value.sessions : [];
  if (sessions.length === 0) return '当前没有打开任何终端会话。';
  const lines = ['当前 ' + sessions.length + ' 个终端会话：'];
  for (const session of sessions) {
    lines.push('- ' + session.id + ' · 主机 ' + session.hostId + ' · ' + session.cols + '×' + session.rows
      + ' · ' + session.status + (session.name ? ' · 名称 ' + session.name : '')
      + ' · 打开于 ' + formatTime(session.createdAt));
  }
  return lines.join('\n');
}

/**
 * Render one directory listing.
 * @param value - `{ path, entries, total, truncated }`.
 * @returns the text block.
 */
export function renderDir(value) {
  const entries = Array.isArray(value?.entries) ? value.entries : [];
  if (typeof value?.error === 'string' && value.error !== '') return '列目录失败：' + value.error;
  if (entries.length === 0) return value?.path + ' 是空目录。';
  const lines = [value.path + ' 下共 ' + (value.total ?? entries.length) + ' 项：'];
  for (const entry of entries) {
    const kind = entry.type === 'dir' ? '[目录] ' : entry.type === 'link' ? '[链接] ' : '       ';
    lines.push('- ' + kind + entry.name + (entry.type === 'dir' ? '' : '  ' + formatBytes(entry.size))
      + '  ' + entry.modeText + '  ' + formatTime(entry.mtime));
  }
  if (value?.truncated === true) lines.push('（条目过多，只列出了前 ' + entries.length + ' 项）');
  return lines.join('\n');
}

/**
 * Render one text-file preview.
 * @param value - `{ path, size, binary, text, offset, limit, totalLines, truncated }`.
 * @returns the text block.
 */
export function renderFilePreview(value) {
  if (typeof value?.error === 'string' && value.error !== '') return '读取失败：' + value.error;
  const head = value.path + '（' + formatBytes(value.size) + '，' + (value.binary === true ? '二进制' : '文本') + '）';
  if (value.binary === true) {
    return head + '\n这是二进制文件，无法按文本预览。可用 ssh_download 下载到本地后再处理。';
  }
  const rows = [head + '，第 ' + (value.offset ?? 1) + ' 行起，共 ' + (value.totalLines ?? '?') + ' 行'];
  rows.push('--- 内容 ---');
  rows.push(typeof value.text === 'string' && value.text !== '' ? clip(value.text.replace(/\s+$/, ''), 16000) : '（空文件）');
  if (value.truncated === true) {
    rows.push('（内容被截断：用 offset 参数从指定行继续读取）');
  }
  return rows.join('\n');
}

/**
 * Render one write result.
 * @param value - `{ ok, path, size, error }`.
 * @returns the text block.
 */
export function renderWrite(value) {
  if (value?.ok !== true) return '写入失败：' + (value?.error ?? '未知原因');
  return '已写入 ' + value.path + '（' + formatBytes(value.size) + '）';
}

/**
 * Render one transfer result.
 * @param value - `{ ok, bytes, remotePath, localPath, error }`.
 * @param direction - `upload` or `download`.
 * @returns the text block.
 */
export function renderTransfer(value, direction) {
  const label = direction === 'download' ? '下载' : '上传';
  if (value?.ok !== true) return label + '失败：' + (value?.error ?? '未知原因');
  const target = direction === 'download' ? value.localPath : value.remotePath;
  return label + '成功：' + formatBytes(value.bytes) + ' → ' + target;
}

/**
 * Render one file operation result.
 * @param value - `{ ok, op, path, to, removed, entry, error }`.
 * @returns the text block.
 */
export function renderFileOp(value) {
  if (value?.ok !== true) return '操作失败：' + (value?.error ?? '未知原因');
  if (value.op === 'stat' && value.entry !== undefined) {
    const entry = value.entry;
    return entry.path + '\n类型：' + (entry.type === 'dir' ? '目录' : entry.type === 'link' ? '符号链接' : '文件')
      + '\n大小：' + formatBytes(entry.size) + '\n权限：' + entry.modeText
      + '\n修改时间：' + formatTime(entry.mtime);
  }
  if (value.op === 'mkdir') return '已创建目录 ' + value.path;
  if (value.op === 'rename') return '已重命名 ' + value.path + ' → ' + value.to;
  if (value.op === 'remove') return '已删除 ' + value.path + (typeof value.removed === 'number' && value.removed > 1 ? '（含 ' + value.removed + ' 项）' : '');
  return '操作完成';
}
// @AI-End pM6wQ 20261104 DSH
