/**
 * Client half of the `dsh-ssh-terminal` bundle.
 *
 * Registers the global sidebar entry (`order: 40`) plus its `main` panel and
 * renders three views against the Host route family `/api/dsh-ssh-terminal/...`:
 *
 *   - 终端 / terminal : xterm.js PTY over SSE (`/terminal/stream`) + POST input,
 *   - 文件 / files    : SFTP listing, text/image preview, edit & save, upload/download,
 *   - 主机 / hosts    : host cards plus the create/edit dialog.
 *
 * The xterm assets are loaded from the plugin's own `/asset/*` routes (never a
 * CDN) and a missing asset degrades the terminal to a plain `<pre>` log plus an
 * input line instead of failing the panel.
 *
 * Every visible string goes through the Client locale service (`zh` + `en`) and
 * every colour is a `--dsw-alias-*` theme token.
 */
// @AI-Begin qT7mK 20261104 DSH
window.__ModuleLoader__.load({
  id: 'dsh-ssh-terminal',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Locale namespace owned by this plugin (same string as the Host bundle id). */
    const NS = 'dsh-ssh-terminal';
    /** Sidebar entry id and `main` panel key: the shell pairs them by id. */
    const PANEL_ID = 'ssh-terminal';
    /** Sidebar sort order inside the frame-wide panel list. */
    const PANEL_ORDER = 40;
    /** Prefix of every Host route consumed by the panel. */
    const BASE = '/api/dsh-ssh-terminal';
    /** Host routes consumed by the panel (all same-origin, relative paths). */
    const API = {
      health: `${BASE}/health`,
      hosts: `${BASE}/hosts`,
      hostSave: `${BASE}/hosts/save`,
      hostDelete: `${BASE}/hosts/delete`,
      hostTest: `${BASE}/hosts/test`,
      termInput: `${BASE}/terminal/input`,
      termResize: `${BASE}/terminal/resize`,
      termClose: `${BASE}/terminal/close`,
      termStream: `${BASE}/terminal/stream`,
      filesList: `${BASE}/files/list`,
      filesRead: `${BASE}/files/read`,
      filesWrite: `${BASE}/files/write`,
      filesRaw: `${BASE}/files/raw`,
      filesUpload: `${BASE}/files/upload`,
      filesMkdir: `${BASE}/files/mkdir`,
      filesRemove: `${BASE}/files/remove`,
      filesRename: `${BASE}/files/rename`,
      assetCss: `${BASE}/asset/xterm.css`,
      assetJs: `${BASE}/asset/xterm.js`,
      assetFit: `${BASE}/asset/addon-fit.js`,
    };
    /** Auth kinds the Host store accepts, in selector order. */
    const AUTH_KINDS = ['password', 'key', 'agent'];
    /** Extensions the file view renders inline with an `<img>`. */
    const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'];
    /** Rows fetched per text-preview page. */
    const PREVIEW_PAGE_LINES = 2000;
    /** Lines kept by the degraded (no-xterm) terminal log. */
    const FALLBACK_LOG_LINES = 400;
    /** xterm palette; fixed dark so the terminal reads the same in both themes. */
    const TERM_THEME = {
      background: '#0d1117',
      foreground: '#d6deeb',
      cursor: '#7aa2f7',
      cursorAccent: '#0d1117',
      selectionBackground: '#264f78',
      black: '#1b1f27',
      red: '#f7768e',
      green: '#9ece6a',
      yellow: '#e0af68',
      blue: '#7aa2f7',
      magenta: '#bb9af7',
      cyan: '#7dcfff',
      white: '#c0caf5',
      brightBlack: '#414868',
      brightRed: '#ff9eab',
      brightGreen: '#b9f27c',
      brightYellow: '#ffd68a',
      brightBlue: '#9ab8ff',
      brightMagenta: '#d4b4ff',
      brightCyan: '#a3e0ff',
      brightWhite: '#e6ebf5',
    };
    // @AI-End qT7mK 20261104 DSH

    // @AI-Begin rW4nP 20261104 DSH
    /** Simplified Chinese copy (key-set source of truth). */
    const zh = {
      'panel.label': 'SSH 终端',
      'panel.title': 'Linux SSH 终端',
      'panel.subtitle': '在侧栏里连接 Linux 主机：交互终端、远端文件预览与上传下载',
      'tab.terminal': '终端',
      'tab.files': '文件',
      'tab.hosts': '主机',
      'common.refresh': '刷新',
      'common.retry': '重试',
      'common.close': '关闭',
      'common.cancel': '取消',
      'common.confirm': '确定',
      'common.save': '保存',
      'common.saving': '保存中…',
      'common.delete': '删除',
      'common.edit': '编辑',
      'common.test': '测试',
      'common.testing': '测试中…',
      'common.add': '新增',
      'common.loading': '加载中…',
      'common.download': '下载',
      'common.upload': '上传',
      'common.rename': '重命名',
      'common.unknown': '未知',
      'error.network': '网络请求失败：{error}',
      'error.http': '请求失败（HTTP {status}）',
      'error.invalidResponse': '服务器返回了无法解析的内容',
      'terminal.host': '主机',
      'terminal.selectHost': '请选择主机',
      'terminal.connect': '连接',
      'terminal.connecting': '连接中…',
      'terminal.disconnect': '断开',
      'terminal.reconnect': '重连',
      'terminal.clear': '清屏',
      'terminal.fontIncrease': '增大字号',
      'terminal.fontDecrease': '减小字号',
      'terminal.status.idle': '未连接',
      'terminal.status.connecting': '连接中',
      'terminal.status.connected': '已连接',
      'terminal.status.exited': '已退出',
      'terminal.status.error': '错误',
      'terminal.session': '会话 {id}',
      'terminal.exited': '远端 shell 已退出（退出码 {code}）',
      'terminal.connectionLost': '连接已中断，可以点「重连」重新打开会话',
      'terminal.fallbackNotice': '终端组件加载失败，已降级为纯文本日志',
      'terminal.fallbackHint': '在下方输入命令后回车；降级模式只能显示纯文本输出。',
      'terminal.inputPlaceholder': '输入命令后回车',
      'terminal.send': '发送',
      'terminal.noHosts': '还没有配置主机，先到「主机」页签新增一台。',
      'terminal.noHostSelected': '请选择一个主机后再连接',
      'terminal.connectFailed': '连接失败：{error}',
      'terminal.error': '终端错误：{error}',
      'terminal.hint': '输入会实时发到远端；切到其它页签不会关闭远端会话。',
      'files.pathPlaceholder': '输入绝对路径后回车',
      'files.refresh': '刷新',
      'files.up': '上一级',
      'files.mkdir': '新建目录',
      'files.upload': '上传',
      'files.download': '下载',
      'files.rename': '重命名',
      'files.delete': '删除',
      'files.name': '名称',
      'files.size': '大小',
      'files.mtime': '修改时间',
      'files.mode': '权限',
      'files.empty': '这个目录是空的',
      'files.loading': '正在读取目录…',
      'files.error': '读取目录失败：{error}',
      'files.truncated': '条目过多，只显示前 {count} 条',
      'files.noHost': '请先选择一个主机',
      'files.selected': '已选中：{name}',
      'files.deleteTitle': '删除「{name}」',
      'files.deleteConfirm': '确定删除「{path}」？目录会连同其中的内容一起删除，且不可撤销。',
      'files.deleted': '已删除 {count} 项',
      'files.deleteFailed': '删除失败：{error}',
      'files.renameTitle': '重命名「{name}」',
      'files.renamed': '已重命名为「{name}」',
      'files.renameFailed': '重命名失败：{error}',
      'files.mkdirTitle': '新建文件夹',
      'files.mkdirDone': '已创建目录「{name}」',
      'files.mkdirFailed': '新建目录失败：{error}',
      'files.newNamePlaceholder': '输入名称',
      'files.uploading': '正在上传 {name}（{index}/{total}）',
      'files.uploadDone': '已上传 {count} 个文件',
      'files.uploadFailed': '上传失败：{error}',
      'files.dropHint': '松开鼠标上传到当前目录',
      'files.downloadStarted': '已开始下载「{name}」',
      'files.previewTitle': '{name}',
      'files.previewLoading': '正在读取文件…',
      'files.previewError': '读取失败：{error}',
      'files.previewPrev': '上一页',
      'files.previewNext': '下一页',
      'files.previewPage': '第 {from}–{to} 行 / 共 {total} 行',
      'files.previewPageUnknown': '从第 {from} 行开始',
      'files.previewBinary': '二进制文件，无法直接预览（{size}）',
      'files.previewTruncated': '文件较大，只显示了其中一部分',
      'files.previewEdit': '编辑',
      'files.previewEditing': '编辑中',
      'files.previewSave': '保存',
      'files.previewSaved': '已保存',
      'files.previewSaveFailed': '保存失败：{error}',
      'files.previewDownload': '下载文件',
      'files.type.dir': '目录',
      'files.type.file': '文件',
      'files.type.link': '链接',
      'hosts.title': '主机',
      'hosts.add': '新增主机',
      'hosts.empty': '还没有配置任何主机',
      'hosts.emptyHint': '点击「新增主机」填写地址、端口与账号；密码保存在本机凭据存储中，不写进主机清单。',
      'hosts.loading': '正在读取主机列表…',
      'hosts.error': '读取主机列表失败：{error}',
      'hosts.noPassword': '未配置密码',
      'hosts.passwordConfigured': '密码已配置',
      'hosts.auth.password': '密码',
      'hosts.auth.key': '私钥',
      'hosts.auth.agent': 'agent',
      'hosts.testOk': '连接成功（{version}，{latency} ms）',
      'hosts.testOkPlain': '连接成功（{latency} ms）',
      'hosts.testFail': '连接失败：{error}',
      'hosts.deleted': '已删除主机「{name}」',
      'hosts.deleteTitle': '删除主机「{name}」',
      'hosts.deleteConfirm': '确定删除主机「{name}」？已保存的密码也会一并移除。',
      'hosts.deleteFailed': '删除失败：{error}',
      'hosts.saved': '主机「{name}」已保存',
      'hosts.form.new': '新增主机',
      'hosts.form.edit': '编辑主机「{name}」',
      'hosts.form.name': '名称',
      'hosts.form.namePlaceholder': '例如：生产 Web 服务器',
      'hosts.form.host': '地址',
      'hosts.form.port': '端口',
      'hosts.form.user': '用户名',
      'hosts.form.userPlaceholder': 'root',
      'hosts.form.auth': '认证方式',
      'hosts.form.password': '密码',
      'hosts.form.passwordPlaceholder': '输入密码',
      'hosts.form.passwordSaved': '已配置，留空不修改',
      'hosts.form.clearPassword': '清除已保存的密码',
      'hosts.form.keyPath': '私钥路径',
      'hosts.form.keyPathHint': '本机私钥文件路径，例如 C:\\Users\\me\\.ssh\\id_rsa',
      'hosts.form.passphrase': '私钥口令',
      'hosts.form.passphraseSaved': '已配置，留空不修改',
      'hosts.form.tags': '标签',
      'hosts.form.tagsHint': '用英文逗号分隔，例如：prod,web',
      'hosts.form.note': '备注',
      'hosts.form.error.name': '请填写主机名称',
      'hosts.form.error.host': '请填写主机地址',
      'hosts.form.error.port': '端口必须是 1–65535 之间的整数',
      'hosts.form.error.save': '保存失败：{error}',
      'hosts.form.testFirstSave': '新增主机需先保存后才能测试连接',
      'version.title': '插件版本',
      'version.local': '本地版本',
      'version.latest': '最新版本',
      'version.upToDate': '已是最新',
      'version.hasUpdate': '有新版本',
      'version.noRelease': '暂无发布版本',
      'version.upgrade': '升级',
      'version.upgrading': '升级中…',
      'version.done': '升级完成',
      'version.failed': '升级失败',
      'version.checkFailed': '检查失败',
      'version.centerMissing': '版本中心未启用',
      'version.confirm': '确认升级 dsh-ssh-terminal 到最新版本？',
    };
    // @AI-End rW4nP 20261104 DSH

    // @AI-Begin sY9cH 20261104 DSH
    /** English copy mirroring every key in {@link zh}. */
    const en = {
      'panel.label': 'SSH terminal',
      'panel.title': 'Linux SSH terminal',
      'panel.subtitle': 'Connect to Linux hosts from the sidebar: interactive terminal plus remote file preview and transfers',
      'tab.terminal': 'Terminal',
      'tab.files': 'Files',
      'tab.hosts': 'Hosts',
      'common.refresh': 'Refresh',
      'common.retry': 'Retry',
      'common.close': 'Close',
      'common.cancel': 'Cancel',
      'common.confirm': 'Confirm',
      'common.save': 'Save',
      'common.saving': 'Saving…',
      'common.delete': 'Delete',
      'common.edit': 'Edit',
      'common.test': 'Test',
      'common.testing': 'Testing…',
      'common.add': 'Add',
      'common.loading': 'Loading…',
      'common.download': 'Download',
      'common.upload': 'Upload',
      'common.rename': 'Rename',
      'common.unknown': 'Unknown',
      'error.network': 'Network request failed: {error}',
      'error.http': 'Request failed (HTTP {status})',
      'error.invalidResponse': 'The server returned an unreadable response',
      'terminal.host': 'Host',
      'terminal.selectHost': 'Select a host',
      'terminal.connect': 'Connect',
      'terminal.connecting': 'Connecting…',
      'terminal.disconnect': 'Disconnect',
      'terminal.reconnect': 'Reconnect',
      'terminal.clear': 'Clear',
      'terminal.fontIncrease': 'Increase font size',
      'terminal.fontDecrease': 'Decrease font size',
      'terminal.status.idle': 'Disconnected',
      'terminal.status.connecting': 'Connecting',
      'terminal.status.connected': 'Connected',
      'terminal.status.exited': 'Exited',
      'terminal.status.error': 'Error',
      'terminal.session': 'Session {id}',
      'terminal.exited': 'The remote shell exited (code {code})',
      'terminal.connectionLost': 'The stream was interrupted; click Reconnect to open the session again',
      'terminal.fallbackNotice': 'The terminal component failed to load; degraded to a plain-text log',
      'terminal.fallbackHint': 'Type a command below and press Enter; the degraded mode shows plain text only.',
      'terminal.inputPlaceholder': 'Type a command and press Enter',
      'terminal.send': 'Send',
      'terminal.noHosts': 'No host configured yet. Add one on the Hosts tab first.',
      'terminal.noHostSelected': 'Select a host before connecting',
      'terminal.connectFailed': 'Connect failed: {error}',
      'terminal.error': 'Terminal error: {error}',
      'terminal.hint': 'Keystrokes go to the remote host immediately; switching tabs does not close the remote session.',
      'files.pathPlaceholder': 'Type an absolute path and press Enter',
      'files.refresh': 'Refresh',
      'files.up': 'Up',
      'files.mkdir': 'New folder',
      'files.upload': 'Upload',
      'files.download': 'Download',
      'files.rename': 'Rename',
      'files.delete': 'Delete',
      'files.name': 'Name',
      'files.size': 'Size',
      'files.mtime': 'Modified',
      'files.mode': 'Mode',
      'files.empty': 'This folder is empty',
      'files.loading': 'Reading directory…',
      'files.error': 'Failed to read the directory: {error}',
      'files.truncated': 'Too many entries; showing the first {count}',
      'files.noHost': 'Select a host first',
      'files.selected': 'Selected: {name}',
      'files.deleteTitle': 'Delete "{name}"',
      'files.deleteConfirm': 'Delete "{path}"? Folders are removed with everything inside, and this cannot be undone.',
      'files.deleted': 'Deleted {count} entries',
      'files.deleteFailed': 'Delete failed: {error}',
      'files.renameTitle': 'Rename "{name}"',
      'files.renamed': 'Renamed to "{name}"',
      'files.renameFailed': 'Rename failed: {error}',
      'files.mkdirTitle': 'New folder',
      'files.mkdirDone': 'Created the folder "{name}"',
      'files.mkdirFailed': 'Failed to create the folder: {error}',
      'files.newNamePlaceholder': 'Enter a name',
      'files.uploading': 'Uploading {name} ({index}/{total})',
      'files.uploadDone': 'Uploaded {count} file(s)',
      'files.uploadFailed': 'Upload failed: {error}',
      'files.dropHint': 'Drop the files to upload into this folder',
      'files.downloadStarted': 'Download of "{name}" started',
      'files.previewTitle': '{name}',
      'files.previewLoading': 'Reading the file…',
      'files.previewError': 'Read failed: {error}',
      'files.previewPrev': 'Previous page',
      'files.previewNext': 'Next page',
      'files.previewPage': 'Lines {from}–{to} of {total}',
      'files.previewPageUnknown': 'Starting at line {from}',
      'files.previewBinary': 'Binary file, cannot be previewed ({size})',
      'files.previewTruncated': 'The file is large; only part of it is shown',
      'files.previewEdit': 'Edit',
      'files.previewEditing': 'Editing',
      'files.previewSave': 'Save',
      'files.previewSaved': 'Saved',
      'files.previewSaveFailed': 'Save failed: {error}',
      'files.previewDownload': 'Download file',
      'files.type.dir': 'Folder',
      'files.type.file': 'File',
      'files.type.link': 'Link',
      'hosts.title': 'Hosts',
      'hosts.add': 'Add host',
      'hosts.empty': 'No host configured yet',
      'hosts.emptyHint': 'Click "Add host" and fill in the address, port and account; the password is kept in the local credential store, not in the host list.',
      'hosts.loading': 'Reading the host list…',
      'hosts.error': 'Failed to read the host list: {error}',
      'hosts.noPassword': 'No password configured',
      'hosts.passwordConfigured': 'Password configured',
      'hosts.auth.password': 'Password',
      'hosts.auth.key': 'Private key',
      'hosts.auth.agent': 'agent',
      'hosts.testOk': 'Connected ({version}, {latency} ms)',
      'hosts.testOkPlain': 'Connected ({latency} ms)',
      'hosts.testFail': 'Connect failed: {error}',
      'hosts.deleted': 'Deleted the host "{name}"',
      'hosts.deleteTitle': 'Delete host "{name}"',
      'hosts.deleteConfirm': 'Delete the host "{name}"? Its saved password is removed as well.',
      'hosts.deleteFailed': 'Delete failed: {error}',
      'hosts.saved': 'Saved the host "{name}"',
      'hosts.form.new': 'Add host',
      'hosts.form.edit': 'Edit host "{name}"',
      'hosts.form.name': 'Name',
      'hosts.form.namePlaceholder': 'e.g. production web server',
      'hosts.form.host': 'Address',
      'hosts.form.port': 'Port',
      'hosts.form.user': 'User',
      'hosts.form.userPlaceholder': 'root',
      'hosts.form.auth': 'Authentication',
      'hosts.form.password': 'Password',
      'hosts.form.passwordPlaceholder': 'Enter the password',
      'hosts.form.passwordSaved': 'Configured; leave blank to keep it',
      'hosts.form.clearPassword': 'Clear the saved password',
      'hosts.form.keyPath': 'Private key path',
      'hosts.form.keyPathHint': 'Path to a local private key, e.g. C:\\Users\\me\\.ssh\\id_rsa',
      'hosts.form.passphrase': 'Key passphrase',
      'hosts.form.passphraseSaved': 'Configured; leave blank to keep it',
      'hosts.form.tags': 'Tags',
      'hosts.form.tagsHint': 'Comma separated, e.g. prod,web',
      'hosts.form.note': 'Note',
      'hosts.form.error.name': 'Please fill in the host name',
      'hosts.form.error.host': 'Please fill in the host address',
      'hosts.form.error.port': 'The port must be an integer between 1 and 65535',
      'hosts.form.error.save': 'Save failed: {error}',
      'hosts.form.testFirstSave': 'Save the new host before testing the connection',
      'version.title': 'Plugin version',
      'version.local': 'Local version',
      'version.latest': 'Latest version',
      'version.upToDate': 'Up to date',
      'version.hasUpdate': 'Update available',
      'version.noRelease': 'No release yet',
      'version.upgrade': 'Upgrade',
      'version.upgrading': 'Upgrading…',
      'version.done': 'Upgrade complete',
      'version.failed': 'Upgrade failed',
      'version.checkFailed': 'Check failed',
      'version.centerMissing': 'Version center is not enabled',
      'version.confirm': 'Upgrade dsh-ssh-terminal to the latest version?',
    };
    // @AI-End sY9cH 20261104 DSH

    // @AI-Begin tB3vL 20261104 DSH
    /** Translate bound by `apply`; used only when the slot does not pass one. */
    let boundTranslate = null;

    /**
     * Interpolate one template string, mirroring the Client locale service.
     * @param template - dictionary template with `{name}` placeholders.
     * @param params - replacement values.
     * @returns the formatted string.
     */
    function fillTemplate(template, params) {
      if (params === undefined || params === null) return String(template);
      return String(template).replace(/\{(\w+)\}/g, (match, name) => (
        params[name] === undefined ? match : String(params[name])
      ));
    }

    /**
     * Translate one key through the bound service, falling back to the built-in
     * dictionaries and finally to the raw key.
     * @param key - dictionary key.
     * @param params - optional interpolation values.
     * @returns the localized text.
     */
    function fallbackTranslate(key, params) {
      const template = typeof boundTranslate === 'function'
        ? boundTranslate(key)
        : (zh[key] ?? en[key] ?? key);
      return fillTemplate(template ?? key, params);
    }

    /**
     * Resolve the translator for one render.
     * @param props - slot props; `t` is passed when the registration sets a locale.
     * @returns a `(key, params?) => string` translator.
     */
    function translateOf(props) {
      const base = props !== null && props !== undefined && typeof props.t === 'function'
        ? props.t
        : fallbackTranslate;
      return (key, params) => fillTemplate(base(key), params);
    }
    // @AI-End tB3vL 20261104 DSH

    // @AI-Begin uE6jR 20261104 DSH
    /** Read one error's message. */
    function messageOf(error) {
      return error instanceof Error ? error.message : String(error);
    }

    /** Whether one caught error is a caller abort. */
    function isAbort(error) {
      return error !== null && typeof error === 'object' && error.name === 'AbortError';
    }

    /** Format one byte count with a compact unit suffix. */
    function formatBytes(value) {
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) return '-';
      if (number < 1024) return `${Math.round(number)} B`;
      const units = ['KB', 'MB', 'GB', 'TB'];
      let size = number / 1024;
      let index = 0;
      while (size >= 1024 && index < units.length - 1) {
        size /= 1024;
        index += 1;
      }
      return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`;
    }

    /** Format one epoch millisecond value as `YYYY-MM-DD HH:mm`. */
    function formatTime(value) {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) return '-';
      const date = new Date(number);
      if (Number.isNaN(date.getTime())) return '-';
      const pad = (part) => String(part).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /** Join one directory path and one child name into an absolute path. */
    function joinPath(dir, name) {
      const base = typeof dir === 'string' && dir !== '' ? dir : '/';
      const trimmed = base.replace(/\/+$/, '');
      return `${trimmed}/${name}`;
    }

    /** Parent directory of one absolute path (`/` stays `/`). */
    function parentOf(target) {
      const text = typeof target === 'string' ? target : '';
      const trimmed = text.replace(/\/+$/, '');
      if (trimmed === '') return '/';
      const cut = trimmed.lastIndexOf('/');
      return cut <= 0 ? '/' : trimmed.slice(0, cut);
    }

    /** Last path segment of one absolute path (`/` stays `/`). */
    function baseNameOf(target) {
      const text = typeof target === 'string' ? target : '';
      const trimmed = text.replace(/\/+$/, '');
      if (trimmed === '') return '/';
      const cut = trimmed.lastIndexOf('/');
      return cut < 0 ? trimmed : trimmed.slice(cut + 1);
    }

    /** Lower-case extension of one path, without the dot. */
    function extensionOf(target) {
      const name = baseNameOf(target);
      const cut = name.lastIndexOf('.');
      return cut <= 0 ? '' : name.slice(cut + 1).toLowerCase();
    }

    /** Whether one path should be previewed as an image. */
    function isImagePath(target) {
      return IMAGE_EXTENSIONS.includes(extensionOf(target));
    }

    /** Split one absolute path into breadcrumb segments (`{name, path}`). */
    function breadcrumbsOf(target) {
      const text = typeof target === 'string' && target !== '' ? target : '/';
      const parts = text.split('/').filter((part) => part !== '');
      const crumbs = [{ name: '/', path: '/' }];
      let accumulated = '';
      for (const part of parts) {
        accumulated += `/${part}`;
        crumbs.push({ name: part, path: accumulated });
      }
      return crumbs;
    }

    /**
     * Approximate ANSI stripping for the degraded terminal log (xterm handles the
     * real escape sequences itself; this only keeps the fallback readable).
     */
    function stripAnsi(text) {
      return String(text)
        .replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '')
        .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
        .replace(/\u001b[@-Z\\-_]/g, '')
        .replace(/\r(?!\n)/g, '');
    }

    /** Normalize lone `\n` into `\r\n` so xterm renders remote text correctly. */
    function toTerminalNewlines(text) {
      return String(text).replace(/\r?\n/g, '\r\n');
    }

    /** Clamp one numeric value into a range. */
    function clampNumber(value, min, max) {
      const number = Number(value);
      if (!Number.isFinite(number)) return min;
      return Math.min(max, Math.max(min, Math.round(number)));
    }

    /** Auth kind of one host record (the store serializes it as a plain string). */
    function authKindOf(host) {
      const raw = host !== null && host !== undefined ? host.auth : undefined;
      const kind = raw !== null && typeof raw === 'object' ? raw.kind : raw;
      return AUTH_KINDS.includes(kind) ? kind : 'password';
    }

    /** Normalize one host record coming from `GET /hosts`. */
    function normalizeHost(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {};
      const id = typeof source.id === 'string' && source.id !== ''
        ? source.id
        : (typeof source.name === 'string' ? source.name : '');
      const port = Number(source.port);
      const tags = Array.isArray(source.tags)
        ? source.tags.filter((tag) => typeof tag === 'string' && tag !== '')
        : [];
      return {
        id,
        name: typeof source.name === 'string' && source.name !== '' ? source.name : id,
        host: typeof source.host === 'string' ? source.host : '',
        port: Number.isFinite(port) && port > 0 ? port : 22,
        user: typeof source.user === 'string' ? source.user : (typeof source.username === 'string' ? source.username : ''),
        auth: authKindOf(source),
        keyPath: typeof source.keyPath === 'string' ? source.keyPath : '',
        tags,
        note: typeof source.note === 'string' ? source.note : '',
        passwordConfigured: source.passwordConfigured === true,
        passphraseConfigured: source.passphraseConfigured === true,
        homePath: typeof source.homePath === 'string' && source.homePath !== '' ? source.homePath : '/',
      };
    }
    // @AI-End uE6jR 20261104 DSH

    // @AI-Begin vF2qD 20261104 DSH
    /**
     * Fetch and decode one plugin JSON route. Non-2xx or `ok:false` answers become
     * a Chinese `Error` carrying the Host's own message.
     * @param url - same-origin relative route.
     * @param options - `method`, `body`, `signal`.
     * @returns the decoded JSON payload.
     */
    async function requestJson(url, options) {
      const settings = options ?? {};
      const headers = { accept: 'application/json' };
      const init = { method: settings.method ?? 'GET', signal: settings.signal, headers, credentials: 'same-origin' };
      if (settings.body !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(settings.body);
      }
      let response = null;
      try {
        response = await fetch(url, init);
      } catch (error) {
        if (isAbort(error)) throw error;
        throw new Error(fallbackTranslate('error.network', { error: messageOf(error) }));
      }
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (response.ok !== true) {
        const message = body !== null && typeof body === 'object' && typeof body.error === 'string' && body.error !== ''
          ? body.error
          : fallbackTranslate('error.http', { status: response.status });
        throw new Error(message);
      }
      if (body === null || typeof body !== 'object') throw new Error(fallbackTranslate('error.invalidResponse'));
      if (body.ok !== true) {
        throw new Error(typeof body.error === 'string' && body.error !== ''
          ? body.error
          : fallbackTranslate('error.invalidResponse'));
      }
      return body;
    }

    /** Percent-encode one query value. */
    function queryValue(value) {
      return encodeURIComponent(String(value ?? ''));
    }

    /** Build `?a=1&b=2` from one object, skipping undefined values. */
    function queryString(params) {
      const parts = [];
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        parts.push(`${key}=${queryValue(value)}`);
      }
      return parts.length === 0 ? '' : `?${parts.join('&')}`;
    }
    // @AI-End vF2qD 20261104 DSH

    // @AI-Begin wG8sN 20261104 DSH
    /** Cached promise for the xterm asset trio (injected exactly once). */
    let xtermPromise = null;

    /** Append one `<link rel=stylesheet>` once, keyed by its href. */
    function ensureStylesheet(href) {
      if (typeof document === 'undefined') return;
      const existing = document.querySelector(`link[data-dsh-plugin-css-asset="${href}"]`);
      if (existing !== null) return;
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.setAttribute('data-dsh-plugin-css-asset', href);
      document.head.appendChild(link);
    }

    /** Load one classic script once, resolving on `load` and rejecting on `error`. */
    function loadScriptOnce(src) {
      const marker = `data-dsh-plugin-script="${src}"`;
      const existing = document.querySelector(`script[${marker}]`);
      if (existing !== null) {
        if (existing.getAttribute('data-dsh-loaded') === '1') return Promise.resolve();
        return new Promise((resolve, reject) => {
          existing.addEventListener('load', () => resolve(), { once: true });
          existing.addEventListener('error', () => reject(new Error(`无法加载 ${src}`)), { once: true });
        });
      }
      return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.async = false;
        script.setAttribute('data-dsh-plugin-script', src);
        script.addEventListener('load', () => {
          script.setAttribute('data-dsh-loaded', '1');
          resolve();
        }, { once: true });
        script.addEventListener('error', () => reject(new Error(`无法加载 ${src}`)), { once: true });
        document.head.appendChild(script);
      });
    }

    /**
     * Load `/asset/xterm.css`, `/asset/xterm.js` and `/asset/addon-fit.js` in
     * order. The promise is cached so the panel never injects a second copy; a
     * rejection clears the cache so the user can retry from the toolbar.
     * @returns a promise resolved once `window.Terminal` and `window.FitAddon` exist.
     */
    function loadXterm() {
      if (xtermPromise !== null) return xtermPromise;
      xtermPromise = (async () => {
        ensureStylesheet(API.assetCss);
        await loadScriptOnce(API.assetJs);
        await loadScriptOnce(API.assetFit);
        if (typeof window.Terminal !== 'function') throw new Error('window.Terminal 不可用');
        if (window.FitAddon === undefined || typeof window.FitAddon.FitAddon !== 'function') {
          throw new Error('window.FitAddon 不可用');
        }
      })();
      xtermPromise.catch(() => {
        xtermPromise = null;
      });
      return xtermPromise;
    }
    // @AI-End wG8sN 20261104 DSH

    // @AI-Begin xH5tW 20261104 DSH
    /** Stylesheet rendered inside the panel; unmounting the panel removes it. */
    const CSS_TEXT = [
      // Page frame, header and tabs.
      '.ssh-page{box-sizing:border-box;width:100%;min-width:0;height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6}',
      '.ssh-head{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;padding:18px clamp(16px,3vw,28px) 0}',
      '.ssh-headMain{min-width:0}',
      '.ssh-title{margin:0;font-size:19px;font-weight:500;line-height:26px}',
      '.ssh-subtitle{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:12.5px}',
      '.ssh-tabs{flex:0 0 auto;display:flex;gap:4px;padding:10px clamp(16px,3vw,28px) 0;border-bottom:.5px solid var(--dsw-alias-border-l1)}',
      '.ssh-tab{height:30px;padding:0 14px;border:.5px solid transparent;border-bottom:0;border-radius:8px 8px 0 0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;cursor:pointer}',
      '.ssh-tab:hover{color:var(--dsw-alias-label-primary)}',
      '.ssh-tab[aria-selected="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-border-l1)}',
      '.ssh-tab:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:-1px}',
      '.ssh-views{flex:1 1 auto;min-height:0;position:relative;display:flex}',
      '.ssh-viewWrap{flex:1 1 auto;min-width:0;min-height:0;display:flex}',
      '.ssh-view{box-sizing:border-box;flex:1 1 auto;min-width:0;min-height:0;height:100%;display:flex;flex-direction:column;gap:10px;padding:12px clamp(16px,3vw,28px) 16px}',
      // Toolbar, buttons and form controls.
      '.ssh-toolbar{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
      '.ssh-toolbarSpacer{flex:1 1 auto}',
      '.ssh-label{color:var(--dsw-alias-label-secondary);font-size:12px;white-space:nowrap}',
      '.ssh-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:1;cursor:pointer;white-space:nowrap}',
      '.ssh-button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.ssh-button:disabled{color:var(--dsw-alias-label-secondary);cursor:default;opacity:.7}',
      '.ssh-button:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.ssh-button--primary{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}',
      '.ssh-button--primary:hover:not(:disabled){filter:brightness(1.08);background:var(--dsw-alias-brand-primary)}',
      '.ssh-button--danger{color:var(--dsw-alias-state-error-primary)}',
      '.ssh-button--icon{width:28px;padding:0;font-size:14px}',
      '.ssh-button--sm{height:24px;padding:0 9px;border-radius:12px;font-size:11.5px}',
      '.ssh-input,.ssh-select{box-sizing:border-box;height:28px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px}',
      '.ssh-input:focus-visible,.ssh-select:focus-visible,.ssh-textarea:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.ssh-input--mono{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace}',
      '.ssh-input--grow{flex:1 1 220px;min-width:120px}',
      '.ssh-textarea{box-sizing:border-box;width:100%;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:1.55;resize:vertical}',
      '.ssh-badge{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11.5px;font-weight:600;white-space:nowrap}',
      '.ssh-badge--ok{color:var(--dsw-alias-state-success-primary)}',
      '.ssh-badge--warn{color:var(--dsw-alias-state-warn-primary)}',
      '.ssh-badge--error{color:var(--dsw-alias-state-error-primary)}',
      '.ssh-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.ssh-notice{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0;padding:7px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);font-size:12.5px;color:var(--dsw-alias-label-secondary)}',
      '.ssh-notice--error{color:var(--dsw-alias-state-error-primary)}',
      '.ssh-notice--ok{color:var(--dsw-alias-state-success-primary)}',
      '.ssh-notice--warn{color:var(--dsw-alias-state-warn-primary)}',
      '.ssh-empty{margin:0;padding:26px 0;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px}',
      // Terminal view.
      '.ssh-termBox{box-sizing:border-box;flex:1 1 auto;min-height:0;padding:8px;border-radius:10px;background:#0d1117;overflow:hidden}',
      '.ssh-termHost{width:100%;height:100%;min-height:0}',
      '.ssh-termHost .xterm{height:100%;padding:2px 4px}',
      '.ssh-termHost .xterm-viewport{background:transparent!important;scrollbar-width:thin}',
      '.ssh-fallbackLog{flex:1 1 auto;min-height:0;overflow:auto;margin:0;padding:10px 12px;border-radius:10px;background:#0d1117;color:#d6deeb;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.ssh-fallbackBar{flex:0 0 auto;display:flex;gap:8px}',
      '.ssh-statusDot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-secondary);flex:0 0 8px}',
      '.ssh-statusDot[data-status="connected"]{background:var(--dsw-alias-state-success-primary)}',
      '.ssh-statusDot[data-status="connecting"]{background:var(--dsw-alias-brand-primary)}',
      '.ssh-statusDot[data-status="error"]{background:var(--dsw-alias-state-error-primary)}',
      '.ssh-statusDot[data-status="exited"]{background:var(--dsw-alias-state-warn-primary)}',
      // File view.
      '.ssh-fileArea{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}',
      '.ssh-fileArea[data-drag="true"]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}',
      '.ssh-crumbs{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:2px;padding:5px 10px;border-bottom:.5px solid var(--dsw-alias-border-l1);font-size:12px}',
      '.ssh-crumb{max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 4px;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}',
      '.ssh-crumb:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.ssh-crumbSep{color:var(--dsw-alias-label-secondary)}',
      '.ssh-fileScroll{flex:1 1 auto;min-height:0;overflow:auto}',
      '.ssh-table{width:100%;border-collapse:collapse;font-size:12.5px}',
      '.ssh-table th{position:sticky;top:0;z-index:1;padding:6px 10px;background:var(--dsw-alias-bg-layer-1);border-bottom:.5px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-weight:500;text-align:left;white-space:nowrap}',
      '.ssh-table td{padding:5px 10px;border-bottom:.5px solid var(--dsw-alias-border-l1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:0}',
      '.ssh-table td.ssh-colName,.ssh-table th.ssh-colName{max-width:none;width:100%}',
      '.ssh-row{cursor:pointer}',
      '.ssh-row:hover td{background:var(--dsw-alias-bg-layer-2)}',
      '.ssh-row[aria-selected="true"] td{background:var(--dsw-alias-bg-layer-2);box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}',
      '.ssh-fileName{display:inline-flex;align-items:center;gap:6px;min-width:0}',
      '.ssh-fileGlyph{flex:0 0 auto;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.ssh-fileGlyph[data-type="dir"]{color:var(--dsw-alias-brand-primary)}',
      '.ssh-dropHint{position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;border:2px dashed var(--dsw-alias-brand-primary);border-radius:10px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-brand-primary);font-size:13px;pointer-events:none}',
      '.ssh-uploadList{flex:0 0 auto;display:flex;flex-direction:column;gap:4px;max-height:96px;overflow:auto;margin:0;padding:0;list-style:none}',
      '.ssh-uploadItem{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}',
      '.ssh-progress{flex:1 1 auto;height:4px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}',
      '.ssh-progressFill{height:100%;border-radius:2px;background:var(--dsw-alias-brand-primary);transition:width .15s ease}',
      '.ssh-progressText{flex:0 0 36px;text-align:right;font-variant-numeric:tabular-nums}',
      // File preview drawer.
      '.ssh-drawerBackdrop{position:absolute;inset:0;z-index:20;display:flex;justify-content:flex-end;background:rgba(0,0,0,.32)}',
      '.ssh-drawer{box-sizing:border-box;display:flex;flex-direction:column;width:min(760px,92%);height:100%;padding:12px 14px 14px;border-left:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);box-shadow:-18px 0 48px rgba(0,0,0,.28)}',
      '.ssh-drawerHead{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding-bottom:8px;border-bottom:.5px solid var(--dsw-alias-border-l1);min-width:0}',
      '.ssh-drawerTitle{margin:0;font-size:14px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ssh-drawerMeta{color:var(--dsw-alias-label-secondary);font-size:11.5px;white-space:nowrap}',
      '.ssh-drawerBody{flex:1 1 auto;min-height:0;overflow:auto;padding-top:10px;display:flex;flex-direction:column;gap:8px}',
      '.ssh-code{margin:0;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px;line-height:1.55;white-space:pre;overflow:auto;tab-size:4}',
      '.ssh-imagePreview{max-width:100%;max-height:420px;object-fit:contain;border-radius:8px;background:var(--dsw-alias-bg-base)}',
      '.ssh-binaryBox{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base)}',
      '.ssh-drawerFoot{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l1)}',
      '.ssh-drawerEditor{box-sizing:border-box;width:100%;min-height:260px;flex:1 1 auto;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px;line-height:1.55}',
      // Host view.
      '.ssh-hostGrid{flex:1 1 auto;min-height:0;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(268px,1fr));gap:10px;align-content:start}',
      '.ssh-hostCard{box-sizing:border-box;display:flex;flex-direction:column;gap:7px;padding:12px 13px;border:.5px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-layer-1)}',
      '.ssh-hostCard:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.ssh-hostHead{display:flex;align-items:center;gap:8px;min-width:0}',
      '.ssh-hostName{margin:0;font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ssh-hostAddress{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;overflow-wrap:anywhere}',
      '.ssh-chips{display:flex;flex-wrap:wrap;gap:4px}',
      '.ssh-chip{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px}',
      '.ssh-cardActions{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}',
      '.ssh-cardResult{margin:0;font-size:11.5px;overflow-wrap:anywhere}',
      '.ssh-cardResult[data-ok="true"]{color:var(--dsw-alias-state-success-primary)}',
      '.ssh-cardResult[data-ok="false"]{color:var(--dsw-alias-state-error-primary)}',
      // Dialog shell (host form, folder name, rename, delete confirm).
      '.ssh-modalBackdrop{position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.34)}',
      '.ssh-modal{box-sizing:border-box;display:flex;flex-direction:column;width:min(520px,100%);max-height:100%;padding:14px 16px 16px;border:.5px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 22px 56px rgba(0,0,0,.32);overflow:auto}',
      '.ssh-modal--wide{width:min(680px,100%)}',
      '.ssh-modalHead{display:flex;align-items:center;gap:8px;padding-bottom:8px}',
      '.ssh-modalTitle{margin:0;font-size:15px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ssh-modalClose{margin-left:auto;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;flex:0 0 26px;padding:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:15px;line-height:1;cursor:pointer}',
      '.ssh-modalClose:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.ssh-formGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:9px}',
      '.ssh-field{display:flex;flex-direction:column;gap:3px;min-width:0}',
      '.ssh-field--wide{grid-column:1/-1}',
      '.ssh-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.ssh-formError{margin:8px 0 0;color:var(--dsw-alias-state-error-primary);font-size:12.5px}',
      '.ssh-formHint{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.ssh-modalFoot{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:12px}',
      // 插件版本区页脚：复用版本中心路由展示与升级本插件。
      '.dst-foot{flex:0 0 auto;display:flex;align-items:center;min-height:36px;padding:8px clamp(16px,3vw,28px);border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dst-version{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;width:100%;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.dst-versionTitle{font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap}',
      '.dst-versionItem{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}',
      '.dst-versionValue{color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}',
      '.dst-versionState{min-width:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.dst-versionState[data-state="update"]{color:var(--dsw-alias-brand-primary)}',
      '.dst-versionState[data-state="error"]{color:var(--dsw-alias-state-error-primary)}',
      '.dst-versionMsg{min-width:0;overflow-wrap:anywhere}',
      '.dst-versionMsg[data-tone="ok"]{color:var(--dsw-alias-brand-primary)}',
      '.dst-versionMsg[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}',
      '.dst-versionSpacer{flex:1 1 auto}',
      '.dst-versionBtn{display:inline-flex;align-items:center;justify-content:center;height:26px;padding:0 11px;border:.5px solid transparent;border-radius:13px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap}',
      '.dst-versionBtn:hover:not(:disabled){filter:brightness(1.08)}',
      '.dst-versionBtn:disabled{cursor:default;opacity:.7}',
      '.dst-versionBtn:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '@media (max-height:520px){.dst-foot{min-height:0;padding:4px clamp(16px,3vw,28px)}.dst-version{gap:2px 8px;font-size:11px}.dst-versionBtn{height:24px;padding:0 8px}}',
      '@media (max-width:520px){.dst-foot{padding:6px 12px}.dst-version{gap:4px 8px}}',
    ].join('\n');

    /**
     * The panel stylesheet, rendered as a `<style>` node so the shell removes it
     * together with the panel.
     * @returns the style element.
     */
    function PanelStyles() {
      return h('style', { 'data-dsh-plugin-css': NS }, CSS_TEXT);
    }
    // @AI-End xH5tW 20261104 DSH

    // @AI-Begin yJ4uM 20261104 DSH
    /**
     * Centered dialog with a backdrop, an Esc handler and a close button; the
     * backdrop closes it on an outside mousedown.
     * @param props - `t`, `title`, `onClose`, `wide` and the dialog body.
     * @returns the dialog element.
     */
    function Modal({ t, title, onClose, wide, children }) {
      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [onClose]);
      return h('div', {
        className: 'ssh-modalBackdrop',
        'data-dsh-modal': '1',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose();
        },
      },
      h('div', {
        className: wide === true ? 'ssh-modal ssh-modal--wide' : 'ssh-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
      },
      h('div', { className: 'ssh-modalHead' },
        h('h2', { className: 'ssh-modalTitle' }, title),
        h('button', {
          type: 'button',
          className: 'ssh-modalClose',
          title: t('common.close'),
          'aria-label': t('common.close'),
          onClick: () => onClose(),
        }, '×')),
      children));
    }

    /** Parse one SSE message payload, tolerating non-JSON frames. */
    function parseEventPayload(event) {
      if (typeof event.data !== 'string' || event.data === '') return null;
      try {
        const parsed = JSON.parse(event.data);
        return parsed !== null && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
    // @AI-End yJ4uM 20261104 DSH

    // @AI-Begin zK7pX 20261104 DSH
    /**
     * Terminal view: xterm.js over the Host SSE stream, degrading to a plain
     * `<pre>` log plus one input line when the assets cannot be loaded.
     * @param props - `t`, `hosts`, `hostId`, `onHostChange` and `active`.
     * @returns the terminal view.
     */
    function TerminalView({ t, hosts, hostId, onHostChange, active }) {
      const [status, setStatus] = React.useState('idle');
      const [errorText, setErrorText] = React.useState('');
      const [fontSize, setFontSize] = React.useState(13);
      const [fallback, setFallback] = React.useState(false);
      const [ready, setReady] = React.useState(false);
      const [retryToken, setRetryToken] = React.useState(0);
      const [sessionId, setSessionId] = React.useState('');
      const [log, setLog] = React.useState('');
      const [inputText, setInputText] = React.useState('');
      const termHostRef = React.useRef(null);
      const termRef = React.useRef(null);
      const fitRef = React.useRef(null);
      const sourceRef = React.useRef(null);
      const sessionRef = React.useRef('');
      const manualCloseRef = React.useRef(false);
      const pendingRef = React.useRef('');
      const flushTimerRef = React.useRef(0);
      const logRef = React.useRef(null);
      const handlersRef = React.useRef({});
      const statusRef = React.useRef('idle');

      statusRef.current = status;

      /** Fit the terminal to its container, ignoring hidden containers. */
      function fitNow() {
        const term = termRef.current;
        const fit = fitRef.current;
        if (term === null || fit === null) return;
        try {
          fit.fit();
        } catch {
          // A hidden container reports zero size; the next activate fixes it.
        }
      }

      /** Fit on the next frame, when the panel has already been laid out. */
      function scheduleFit() {
        if (typeof window.requestAnimationFrame !== 'function') {
          fitNow();
          return;
        }
        window.requestAnimationFrame(() => fitNow());
      }

      /** Append output to xterm, or to the degraded log when xterm is missing. */
      function showOutput(raw) {
        const term = termRef.current;
        if (term !== null) {
          try {
            term.write(raw);
          } catch {
            // A disposed terminal mid-teardown simply drops the chunk.
          }
          return;
        }
        setLog((previous) => {
          const merged = previous + stripAnsi(raw);
          const lines = merged.split('\n');
          return lines.length > FALLBACK_LOG_LINES
            ? lines.slice(lines.length - FALLBACK_LOG_LINES).join('\n')
            : merged;
        });
      }

      /** Close the SSE stream without marking the session closed. */
      function closeSource() {
        const source = sourceRef.current;
        sourceRef.current = null;
        if (source === null) return;
        manualCloseRef.current = true;
        try {
          source.close();
        } catch {
          // An already-closed EventSource is harmless.
        }
      }

      /** Send whatever keystrokes are still buffered. */
      function flushInput() {
        if (flushTimerRef.current !== 0) {
          window.clearTimeout(flushTimerRef.current);
          flushTimerRef.current = 0;
        }
        const data = pendingRef.current;
        pendingRef.current = '';
        const session = sessionRef.current;
        if (data === '' || session === '') return;
        requestJson(API.termInput, { method: 'POST', body: { session, data } }).catch((error) => {
          setStatus('error');
          setErrorText(fallbackTranslate('terminal.error', { error: messageOf(error) }));
        });
      }

      /** Buffer one xterm data chunk and coalesce it into a single POST. */
      function queueInput(data) {
        pendingRef.current += data;
        if (flushTimerRef.current !== 0) return;
        flushTimerRef.current = window.setTimeout(() => {
          flushTimerRef.current = 0;
          flushInput();
        }, 16);
      }

      /**
       * Push the local (and remote) window size; called by `term.onResize` and
       * ignored while no session is open yet.
       */
      function pushResize(cols, rows) {
        const session = sessionRef.current;
        if (session === '') return;
        requestJson(API.termResize, {
          method: 'POST',
          body: { session, cols: clampNumber(cols, 20, 500), rows: clampNumber(rows, 5, 200) },
        }).catch(() => {});
      }

      handlersRef.current = { queueInput, pushResize, flushInput };

      // Build the xterm instance (or fall back) once per retry.
      React.useEffect(() => {
        let disposed = false;
        setFallback(false);
        setReady(false);
        loadXterm().then(() => {
          const node = termHostRef.current;
          if (disposed || node === null) return;
          try {
            const term = new window.Terminal({
              fontFamily: 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace',
              fontSize,
              theme: { ...TERM_THEME },
              cursorBlink: true,
              scrollback: 5000,
              convertEol: false,
              allowProposedApi: false,
            });
            const fit = new window.FitAddon.FitAddon();
            term.loadAddon(fit);
            term.open(node);
            termRef.current = term;
            fitRef.current = fit;
            term.onData((data) => handlersRef.current.queueInput(data));
            term.onResize(({ cols, rows }) => handlersRef.current.pushResize(cols, rows));
            setReady(true);
            scheduleFit();
          } catch {
            setFallback(true);
          }
        }).catch(() => {
          if (disposed) return;
          setFallback(true);
        });
        return () => {
          disposed = true;
          closeSource();
          if (flushTimerRef.current !== 0) {
            window.clearTimeout(flushTimerRef.current);
            flushTimerRef.current = 0;
          }
          const term = termRef.current;
          termRef.current = null;
          fitRef.current = null;
          sessionRef.current = '';
          if (term !== null) {
            try {
              term.dispose();
            } catch {
              // Disposing twice is a no-op in xterm.
            }
          }
        };
        // `fontSize` is applied through its own effect; the instance is rebuilt
        // only when the assets are retried.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [retryToken]);

      // Apply the font size live, then re-fit so the PTY columns stay accurate.
      React.useEffect(() => {
        const term = termRef.current;
        if (term === null) return;
        term.options.fontSize = fontSize;
        scheduleFit();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [fontSize]);

      // Re-fit whenever the terminal view becomes the visible tab.
      React.useEffect(() => {
        if (active !== true) return;
        scheduleFit();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [active]);

      // Track container size changes (window resize, tab switch, panel resize).
      React.useEffect(() => {
        if (ready !== true) return undefined;
        const node = termHostRef.current;
        if (node === null || typeof window.ResizeObserver !== 'function') return undefined;
        let frame = 0;
        const observer = new window.ResizeObserver(() => {
          if (frame !== 0) window.cancelAnimationFrame(frame);
          frame = window.requestAnimationFrame(() => {
            frame = 0;
            fitNow();
          });
        });
        observer.observe(node);
        return () => {
          if (frame !== 0) window.cancelAnimationFrame(frame);
          observer.disconnect();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [ready]);

      // Keep the degraded log pinned to the newest line.
      React.useEffect(() => {
        const node = logRef.current;
        if (node === null) return;
        node.scrollTop = node.scrollHeight;
      }, [log]);

      // Drop the stream when the panel unmounts behind our back.
      React.useEffect(() => () => {
        closeSource();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      /** Open one SSE stream; the Host creates the session when `session` is absent. */
      function connect() {
        if (hostId === '') {
          setErrorText(t('terminal.noHostSelected'));
          return;
        }
        if (typeof window.EventSource !== 'function') {
          setStatus('error');
          setErrorText(t('terminal.connectFailed', { error: 'EventSource 不可用' }));
          return;
        }
        closeSource();
        manualCloseRef.current = false;
        setErrorText('');
        setStatus('connecting');
        const term = termRef.current;
        const cols = term === null ? 100 : clampNumber(term.cols, 2, 500);
        const rows = term === null ? 30 : clampNumber(term.rows, 1, 200);
        let source;
        try {
          source = new window.EventSource(`${API.termStream}${queryString({ host: hostId, cols, rows, since: 0 })}`);
        } catch (error) {
          setStatus('error');
          setErrorText(t('terminal.connectFailed', { error: messageOf(error) }));
          return;
        }
        sourceRef.current = source;
        source.addEventListener('hello', (event) => {
          const payload = parseEventPayload(event);
          if (payload !== null && typeof payload.session === 'string' && payload.session !== '') {
            sessionRef.current = payload.session;
            setSessionId(payload.session);
          }
          if (payload !== null && typeof payload.banner === 'string' && payload.banner !== '') {
            showOutput(`${toTerminalNewlines(payload.banner)}\r\n`);
          }
          setStatus('connected');
          scheduleFit();
        });
        source.addEventListener('data', (event) => {
          const payload = parseEventPayload(event);
          if (payload !== null && typeof payload.data === 'string') showOutput(payload.data);
        });
        source.addEventListener('exit', (event) => {
          const payload = parseEventPayload(event);
          const code = payload !== null && payload.exitCode !== undefined && payload.exitCode !== null
            ? payload.exitCode
            : '?';
          showOutput(`\r\n${toTerminalNewlines(t('terminal.exited', { code }))}\r\n`);
          setStatus('exited');
          closeSource();
        });
        source.addEventListener('error', (event) => {
          if (typeof event.data === 'string' && event.data !== '') {
            const payload = parseEventPayload(event);
            setStatus('error');
            setErrorText(t('terminal.error', {
              error: payload !== null && typeof payload.error === 'string' && payload.error !== ''
                ? payload.error
                : t('common.unknown'),
            }));
            closeSource();
            return;
          }
          if (manualCloseRef.current === true || sourceRef.current !== source) return;
          setStatus('error');
          setErrorText(t('terminal.connectionLost'));
          closeSource();
        });
      }

      /** Close the SSE stream and the remote session behind it. */
      function disconnect() {
        flushInput();
        closeSource();
        const session = sessionRef.current;
        sessionRef.current = '';
        setSessionId('');
        if (session !== '') {
          requestJson(API.termClose, { method: 'POST', body: { session } }).catch(() => {});
        }
        setStatus('idle');
        setErrorText('');
      }

      /** Clear the local screen / degraded log. */
      function clearScreen() {
        const term = termRef.current;
        if (term === null) {
          setLog('');
          return;
        }
        try {
          term.clear();
        } catch {
          // Clearing a disposed terminal is a no-op.
        }
      }

      /** Send the degraded-mode input line to the remote shell. */
      function sendLine() {
        const session = sessionRef.current;
        if (session === '') return;
        const line = inputText;
        setInputText('');
        showOutput(`${line}\r\n`);
        requestJson(API.termInput, { method: 'POST', body: { session, data: `${line}\r` } }).catch((error) => {
          setStatus('error');
          setErrorText(t('terminal.error', { error: messageOf(error) }));
        });
      }

      /** Retry the asset load after a failure. */
      function retryAssets() {
        setErrorText('');
        setRetryToken((token) => token + 1);
      }

      const connecting = status === 'connecting';
      const connected = status === 'connected';
      const canConnect = hostId !== '' && (ready === true || fallback === true) && !connecting;

      return h('div', { className: 'ssh-view', 'data-dsh-view': 'terminal' },
        h('div', { className: 'ssh-toolbar' },
          h('span', { className: 'ssh-label' }, t('terminal.host')),
          h('select', {
            className: 'ssh-select',
            'data-dsh-field': 'host',
            value: hostId,
            disabled: hosts.length === 0,
            onChange: (event) => onHostChange(event.target.value),
          },
          hosts.length === 0
            ? h('option', { value: '' }, t('terminal.selectHost'))
            : hosts.map((host) => h('option', { key: host.id, value: host.id },
              `${host.name} · ${host.user}@${host.host}:${host.port}`))),
          connected || connecting
            ? h('button', {
              type: 'button',
              className: 'ssh-button ssh-button--danger',
              'data-dsh-action': 'disconnect',
              onClick: () => disconnect(),
            }, t('terminal.disconnect'))
            : h('button', {
              type: 'button',
              className: 'ssh-button ssh-button--primary',
              'data-dsh-action': 'connect',
              disabled: canConnect !== true,
              onClick: () => connect(),
            }, connecting ? t('terminal.connecting') : (status === 'error' || status === 'exited' ? t('terminal.reconnect') : t('terminal.connect'))),
          h('button', {
            type: 'button',
            className: 'ssh-button',
            'data-dsh-action': 'clear',
            onClick: () => clearScreen(),
          }, t('terminal.clear')),
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--icon',
            'data-dsh-action': 'font-down',
            title: t('terminal.fontDecrease'),
            'aria-label': t('terminal.fontDecrease'),
            onClick: () => setFontSize((value) => clampNumber(value - 1, 10, 24)),
          }, 'A-'),
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--icon',
            'data-dsh-action': 'font-up',
            title: t('terminal.fontIncrease'),
            'aria-label': t('terminal.fontIncrease'),
            onClick: () => setFontSize((value) => clampNumber(value + 1, 10, 24)),
          }, 'A+'),
          h('span', { className: 'ssh-toolbarSpacer' }),
          h('span', { className: 'ssh-badge', 'data-dsh-status': status },
            h('span', { className: 'ssh-statusDot', 'data-status': status }),
            t(`terminal.status.${status}`)),
          sessionId === ''
            ? null
            : h('span', { className: 'ssh-badge', 'data-dsh-session': sessionId }, t('terminal.session', { id: sessionId }))),
        errorText === ''
          ? null
          : h('p', { className: 'ssh-notice ssh-notice--error', 'data-dsh-error': 'terminal' }, errorText),
        fallback === true
          ? h('p', { className: 'ssh-notice ssh-notice--warn', 'data-dsh-notice': 'fallback' },
            t('terminal.fallbackNotice'),
            h('button', {
              type: 'button',
              className: 'ssh-button ssh-button--sm',
              'data-dsh-action': 'retry-assets',
              onClick: () => retryAssets(),
            }, t('common.retry')))
          : null,
        hosts.length === 0 ? h('p', { className: 'ssh-empty' }, t('terminal.noHosts')) : null,
        fallback === true
          ? h(React.Fragment, null,
            h('pre', { className: 'ssh-fallbackLog', 'data-dsh-view-log': 'terminal', ref: logRef }, log),
            h('div', { className: 'ssh-fallbackBar' },
              h('input', {
                className: 'ssh-input ssh-input--grow ssh-input--mono',
                type: 'text',
                value: inputText,
                placeholder: t('terminal.inputPlaceholder'),
                'data-dsh-field': 'terminal-input',
                onChange: (event) => setInputText(event.target.value),
                onKeyDown: (event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  sendLine();
                },
              }),
              h('button', {
                type: 'button',
                className: 'ssh-button',
                'data-dsh-action': 'terminal-send',
                disabled: sessionRef.current === '',
                onClick: () => sendLine(),
              }, t('terminal.send'))))
          : h('div', { className: 'ssh-termBox' },
            h('div', { className: 'ssh-termHost', 'data-dsh-term-host': '1', ref: termHostRef })),
        h('p', { className: 'ssh-hint' }, fallback === true ? t('terminal.fallbackHint') : t('terminal.hint')));
    }
    // @AI-End zK7pX 20261104 DSH

    // @AI-Begin aM2rB 20261104 DSH
    /** Split the comma-separated tags field into a clean array. */
    function splitTags(text) {
      return String(text ?? '')
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag !== '');
    }

    /**
     * Render the success line of a `/hosts/test` payload.
     * @param t - translator for the current render.
     * @param body - decoded JSON answer.
     * @returns the localized description.
     */
    function describeTest(t, body) {
      const source = body !== null && typeof body === 'object' ? body : {};
      const latency = Number(source.latencyMs);
      const version = typeof source.serverVersion === 'string' ? source.serverVersion : '';
      const shownLatency = Number.isFinite(latency) ? Math.round(latency) : 0;
      return version === ''
        ? t('hosts.testOkPlain', { latency: shownLatency })
        : t('hosts.testOk', { version, latency: shownLatency });
    }

    /** Normalize one `/files/list` entry and sort folders before files. */
    function normalizeEntries(rawEntries) {
      const list = Array.isArray(rawEntries) ? rawEntries : [];
      const entries = list
        .map((raw) => {
          const source = raw !== null && typeof raw === 'object' ? raw : {};
          const type = source.type === 'dir' || source.type === 'link' ? source.type : 'file';
          const name = typeof source.name === 'string' ? source.name : '';
          return {
            name,
            path: typeof source.path === 'string' && source.path !== '' ? source.path : `/${name}`,
            type,
            size: Number(source.size) || 0,
            mode: Number(source.mode) || 0,
            modeText: typeof source.modeText === 'string' ? source.modeText : '',
            mtime: Number(source.mtime) || 0,
          };
        })
        .filter((entry) => entry.name !== '');
      entries.sort((left, right) => {
        const leftDir = left.type === 'dir' ? 0 : 1;
        const rightDir = right.type === 'dir' ? 0 : 1;
        if (leftDir !== rightDir) return leftDir - rightDir;
        return left.name.localeCompare(right.name);
      });
      return entries;
    }
    // @AI-End aM2rB 20261104 DSH

    // @AI-Begin bN9dQ 20261104 DSH
    /**
     * File view: SFTP listing with breadcrumbs, transfers and the preview drawer.
     * @param props - `t`, `hosts`, `hostId`, `onHostChange` and `active`.
     * @returns the file view.
     */
    function FilesView({ t, hosts, hostId, onHostChange, active }) {
      const [dirPath, setDirPath] = React.useState('/');
      const [pathInput, setPathInput] = React.useState('/');
      const [entries, setEntries] = React.useState([]);
      const [loading, setLoading] = React.useState(false);
      const [errorText, setErrorText] = React.useState('');
      const [truncated, setTruncated] = React.useState(false);
      const [notice, setNotice] = React.useState(null);
      const [selected, setSelected] = React.useState(null);
      const [preview, setPreview] = React.useState(null);
      const [uploads, setUploads] = React.useState([]);
      const [dragActive, setDragActive] = React.useState(false);
      const [dialog, setDialog] = React.useState(null);
      const fileInputRef = React.useRef(null);
      const loadTokenRef = React.useRef(0);
      const uploadSeqRef = React.useRef(0);

      /** Load one directory listing into the table. */
      function loadDirectory(target) {
        const wanted = typeof target === 'string' && target !== '' ? target : dirPath;
        if (hostId === '') {
          setEntries([]);
          setLoading(false);
          return;
        }
        const token = loadTokenRef.current + 1;
        loadTokenRef.current = token;
        setLoading(true);
        setErrorText('');
        requestJson(`${API.filesList}${queryString({ host: hostId, path: wanted })}`)
          .then((body) => {
            if (loadTokenRef.current !== token) return;
            const nextPath = typeof body.path === 'string' && body.path !== '' ? body.path : wanted;
            setEntries(normalizeEntries(body.entries));
            setTruncated(body.truncated === true);
            setDirPath(nextPath);
            setPathInput(nextPath);
            setLoading(false);
          })
          .catch((error) => {
            if (loadTokenRef.current !== token) return;
            setEntries([]);
            setLoading(false);
            setErrorText(t('files.error', { error: messageOf(error) }));
          });
      }

      /** Move to one directory (or reload the current one). */
      function navigate(target) {
        if (target === dirPath) {
          loadDirectory(dirPath);
          return;
        }
        setSelected(null);
        setDirPath(target);
        setPathInput(target);
      }

      /** Read one text page; `offset` is a 1-based start line (0 means the start). */
      function readPage(entry, offset) {
        setPreview({
          entry,
          mode: 'text',
          loading: true,
          error: '',
          text: '',
          offset: Number(offset) || 0,
          totalLines: null,
          truncated: false,
          size: entry.size,
          modeText: entry.modeText,
        });
        requestJson(`${API.filesRead}${queryString({
          host: hostId,
          path: entry.path,
          offset: Number(offset) || 0,
          limit: PREVIEW_PAGE_LINES,
        })}`)
          .then((body) => {
            const totalLines = Number(body.totalLines);
            setPreview({
              entry,
              mode: body.binary === true ? 'binary' : 'text',
              loading: false,
              error: '',
              text: typeof body.text === 'string' ? body.text : '',
              offset: Number(body.offset) || Number(offset) || 0,
              totalLines: Number.isFinite(totalLines) ? totalLines : null,
              truncated: body.truncated === true,
              size: Number(body.size) || entry.size,
              modeText: typeof body.modeText === 'string' && body.modeText !== '' ? body.modeText : entry.modeText,
            });
          })
          .catch((error) => {
            setPreview({
              entry,
              mode: 'none',
              loading: false,
              error: t('files.previewError', { error: messageOf(error) }),
              text: '',
              offset: 0,
              totalLines: null,
              truncated: false,
              size: entry.size,
              modeText: entry.modeText,
            });
          });
      }

      /** Open the preview drawer for one entry (image, text or binary). */
      function openPreview(entry) {
        setSelected(entry);
        if (isImagePath(entry.path)) {
          setPreview({
            entry,
            mode: 'image',
            loading: false,
            error: '',
            text: '',
            offset: 0,
            totalLines: null,
            truncated: false,
            size: entry.size,
            modeText: entry.modeText,
          });
          return;
        }
        readPage(entry, 0);
      }

      /** Save the edited text back to the remote file. */
      function savePreview(text) {
        if (preview === null) return;
        const entry = preview.entry;
        setPreview((previous) => (previous === null ? null : { ...previous, saving: true, error: '' }));
        requestJson(API.filesWrite, { method: 'POST', body: { host: hostId, path: entry.path, text } })
          .then(() => {
            setPreview((previous) => (previous === null ? null : { ...previous, saving: false }));
            setNotice({ kind: 'ok', text: t('files.previewSaved') });
            loadDirectory(dirPath);
          })
          .catch((error) => {
            setPreview((previous) => (previous === null ? null : {
              ...previous,
              saving: false,
              error: t('files.previewSaveFailed', { error: messageOf(error) }),
            }));
          });
      }

      /** Start one browser download for the selected (or previewed) entry. */
      function startDownload(entry) {
        if (entry === null || hostId === '') return;
        const href = `${API.filesRaw}${queryString({ host: hostId, path: entry.path, download: 1 })}`;
        const anchor = document.createElement('a');
        anchor.href = href;
        anchor.download = baseNameOf(entry.path);
        anchor.rel = 'noopener';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setNotice({ kind: 'ok', text: t('files.downloadStarted', { name: baseNameOf(entry.path) }) });
      }

      /** Patch one upload row. */
      function patchUpload(id, changes) {
        setUploads((previous) => previous.map((item) => (item.id === id ? { ...item, ...changes } : item)));
      }

      /**
       * Upload one file with `XMLHttpRequest` so `upload.onprogress` drives the
       * progress bar; resolves with `{ok, error}` instead of throwing.
       */
      function uploadOne(file, remotePath, onProgress) {
        return new Promise((resolve) => {
          let settled = false;
          const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
          };
          let xhr;
          try {
            xhr = new XMLHttpRequest();
          } catch (error) {
            finish({ ok: false, error: messageOf(error) });
            return;
          }
          xhr.open('POST', `${API.filesUpload}${queryString({ host: hostId, path: remotePath, overwrite: 1 })}`);
          xhr.setRequestHeader('content-type', 'application/octet-stream');
          xhr.upload.onprogress = (event) => {
            if (event.lengthComputable !== true || event.total <= 0) return;
            onProgress(Math.round((event.loaded / event.total) * 100));
          };
          xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
              finish({ ok: true });
              return;
            }
            let message = '';
            try {
              const body = JSON.parse(xhr.responseText);
              if (body !== null && typeof body.error === 'string') message = body.error;
            } catch {
              message = '';
            }
            finish({ ok: false, error: message === '' ? t('error.http', { status: xhr.status }) : message });
          };
          xhr.onerror = () => finish({ ok: false, error: t('error.network', { error: 'XMLHttpRequest' }) });
          xhr.onabort = () => finish({ ok: false, error: t('common.cancel') });
          try {
            xhr.send(file);
          } catch (error) {
            finish({ ok: false, error: messageOf(error) });
          }
        });
      }

      /** Upload every dropped / picked file into the current directory. */
      function uploadFiles(fileList) {
        if (hostId === '' || fileList === null || fileList === undefined) return;
        const files = Array.from(fileList).filter((file) => file !== null && file !== undefined && typeof file.name === 'string');
        if (files.length === 0) return;
        const targetPath = dirPath;
        const batch = files.map((file) => {
          uploadSeqRef.current += 1;
          return { id: uploadSeqRef.current, name: file.name, percent: 0, status: 'pending', error: '' };
        });
        setUploads((previous) => [...previous, ...batch]);
        void (async () => {
          let done = 0;
          for (let index = 0; index < files.length; index += 1) {
            const file = files[index];
            const item = batch[index];
            patchUpload(item.id, { status: 'uploading' });
            setNotice({ kind: 'info', text: t('files.uploading', { name: file.name, index: index + 1, total: files.length }) });
            const result = await uploadOne(file, joinPath(targetPath, file.name), (percent) => {
              patchUpload(item.id, { percent });
            });
            if (result.ok === true) {
              done += 1;
              patchUpload(item.id, { status: 'done', percent: 100, error: '' });
            } else {
              patchUpload(item.id, { status: 'error', error: result.error });
              setNotice({ kind: 'error', text: t('files.uploadFailed', { error: result.error }) });
            }
          }
          if (done > 0) {
            setNotice({ kind: 'ok', text: t('files.uploadDone', { count: done }) });
            loadDirectory(targetPath);
          }
        })();
      }

      /** Open the delete confirmation for the selected entry. */
      function askDelete() {
        if (selected === null) return;
        setDialog({ kind: 'delete', value: '', error: '', entry: selected });
      }

      /** Run the action behind the current small dialog. */
      function submitDialog(value) {
        if (dialog === null) return;
        const text = String(value ?? '').trim();
        if (dialog.kind !== 'delete' && text === '') {
          setDialog({ ...dialog, error: t('files.newNamePlaceholder') });
          return;
        }
        setDialog({ ...dialog, busy: true, error: '' });
        if (dialog.kind === 'mkdir') {
          requestJson(API.filesMkdir, { method: 'POST', body: { host: hostId, path: joinPath(dirPath, text) } })
            .then(() => {
              setDialog(null);
              setNotice({ kind: 'ok', text: t('files.mkdirDone', { name: text }) });
              loadDirectory(dirPath);
            })
            .catch((error) => {
              setDialog({ ...dialog, busy: false, error: t('files.mkdirFailed', { error: messageOf(error) }) });
            });
          return;
        }
        if (dialog.kind === 'rename') {
          const entry = dialog.entry;
          requestJson(API.filesRename, {
            method: 'POST',
            body: { host: hostId, from: entry.path, to: joinPath(parentOf(entry.path), text) },
          })
            .then(() => {
              setDialog(null);
              setSelected(null);
              setNotice({ kind: 'ok', text: t('files.renamed', { name: text }) });
              loadDirectory(dirPath);
            })
            .catch((error) => {
              setDialog({ ...dialog, busy: false, error: t('files.renameFailed', { error: messageOf(error) }) });
            });
          return;
        }
        const entry = dialog.entry;
        requestJson(API.filesRemove, {
          method: 'POST',
          body: { host: hostId, path: entry.path, recursive: entry.type === 'dir' },
        })
          .then((body) => {
            const removed = Number(body.removed);
            const count = Number.isFinite(removed) && removed > 0 ? removed : 1;
            setDialog(null);
            setSelected(null);
            if (preview !== null && preview.entry.path === entry.path) setPreview(null);
            setNotice({ kind: 'ok', text: t('files.deleted', { count }) });
            loadDirectory(dirPath);
          })
          .catch((error) => {
            setDialog({ ...dialog, busy: false, error: t('files.deleteFailed', { error: messageOf(error) }) });
          });
      }

      // Reload whenever the tab becomes visible, the host changes or the path moves.
      React.useEffect(() => {
        if (hostId === '') {
          setEntries([]);
          setLoading(false);
          return;
        }
        if (active !== true) return;
        loadDirectory(dirPath);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [active, hostId, dirPath]);

      // Reset the browser when the selected host changes.
      React.useEffect(() => {
        setSelected(null);
        setPreview(null);
        setNotice(null);
        setUploads([]);
        setDirPath('/');
        setPathInput('/');
        setTruncated(false);
      }, [hostId]);

      const crumbs = breadcrumbsOf(dirPath);
      const canUseHost = hostId !== '';
      const busyDialog = dialog !== null && dialog.busy === true;

      const toolbar = h('div', { className: 'ssh-toolbar' },
        h('span', { className: 'ssh-label' }, t('terminal.host')),
        h('select', {
          className: 'ssh-select',
          'data-dsh-field': 'files-host',
          value: hostId,
          disabled: hosts.length === 0,
          onChange: (event) => onHostChange(event.target.value),
        },
        hosts.length === 0
          ? h('option', { value: '' }, t('terminal.selectHost'))
          : hosts.map((host) => h('option', { key: host.id, value: host.id }, host.name))),
        h('input', {
          className: 'ssh-input ssh-input--grow ssh-input--mono',
          type: 'text',
          value: pathInput,
          placeholder: t('files.pathPlaceholder'),
          'data-dsh-field': 'files-path',
          onChange: (event) => setPathInput(event.target.value),
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const wanted = pathInput.trim();
            if (wanted === '') return;
            navigate(wanted.startsWith('/') ? wanted : `/${wanted}`);
          },
        }),
        h('button', {
          type: 'button',
          className: 'ssh-button',
          'data-dsh-action': 'files-refresh',
          disabled: canUseHost !== true,
          onClick: () => loadDirectory(dirPath),
        }, t('files.refresh')),
        h('button', {
          type: 'button',
          className: 'ssh-button',
          'data-dsh-action': 'files-up',
          disabled: canUseHost !== true,
          onClick: () => navigate(parentOf(dirPath)),
        }, t('files.up')),
        h('button', {
          type: 'button',
          className: 'ssh-button',
          'data-dsh-action': 'files-mkdir',
          disabled: canUseHost !== true,
          onClick: () => setDialog({ kind: 'mkdir', value: '', error: '', busy: false }),
        }, t('files.mkdir')),
        h('button', {
          type: 'button',
          className: 'ssh-button',
          'data-dsh-action': 'files-upload',
          disabled: canUseHost !== true,
          onClick: () => {
            const input = fileInputRef.current;
            if (input !== null) input.click();
          },
        }, t('files.upload')),
        h('span', { className: 'ssh-toolbarSpacer' }),
        h('button', {
          type: 'button',
          className: 'ssh-button',
          'data-dsh-action': 'files-download',
          disabled: selected === null,
          onClick: () => startDownload(selected),
        }, t('files.download')),
        h('button', {
          type: 'button',
          className: 'ssh-button',
          'data-dsh-action': 'files-rename',
          disabled: selected === null,
          onClick: () => {
            if (selected === null) return;
            setDialog({ kind: 'rename', value: selected.name, error: '', busy: false, entry: selected });
          },
        }, t('files.rename')),
        h('button', {
          type: 'button',
          className: 'ssh-button ssh-button--danger',
          'data-dsh-action': 'files-delete',
          disabled: selected === null,
          onClick: () => askDelete(),
        }, t('files.delete')),
        h('input', {
          type: 'file',
          multiple: true,
          ref: fileInputRef,
          'data-dsh-field': 'files-upload-input',
          style: { display: 'none' },
          onChange: (event) => {
            uploadFiles(event.target.files);
            event.target.value = '';
          },
        }));

      const uploadNodes = uploads.length === 0
        ? null
        : h('ul', { className: 'ssh-uploadList', 'data-dsh-uploads': '1' }, uploads.map((item) => h('li', {
          key: item.id,
          className: 'ssh-uploadItem',
          'data-dsh-upload': item.name,
          'data-dsh-upload-status': item.status,
        },
        h('span', null, item.name),
        h('span', { className: 'ssh-progress' }, h('span', {
          className: 'ssh-progressFill',
          style: { width: `${item.status === 'error' ? 100 : item.percent}%` },
        })),
        h('span', { className: 'ssh-progressText' }, item.status === 'error' ? '!' : `${item.percent}%`))));

      const body = loading === true && entries.length === 0
        ? h('p', { className: 'ssh-empty' }, t('files.loading'))
        : (entries.length === 0
          ? h('p', { className: 'ssh-empty' }, t('files.empty'))
          : h('table', { className: 'ssh-table', 'data-dsh-file-table': '1' },
            h('thead', null, h('tr', null,
              h('th', { className: 'ssh-colName' }, t('files.name')),
              h('th', null, t('files.size')),
              h('th', null, t('files.mtime')),
              h('th', null, t('files.mode')))),
            h('tbody', null, entries.map((entry) => h('tr', {
              key: entry.path,
              className: 'ssh-row',
              'data-dsh-entry': entry.name,
              'data-dsh-entry-type': entry.type,
              'aria-selected': selected !== null && selected.path === entry.path,
              onClick: () => setSelected(entry),
              onDoubleClick: () => {
                if (entry.type === 'dir') {
                  navigate(entry.path);
                  return;
                }
                openPreview(entry);
              },
            },
            h('td', { className: 'ssh-colName' },
              h('span', { className: 'ssh-fileName' },
                h('span', { className: 'ssh-fileGlyph', 'data-type': entry.type },
                  entry.type === 'dir' ? '▸' : (entry.type === 'link' ? '@' : '·')),
                h('span', null, entry.name))),
            h('td', null, entry.type === 'dir' ? '-' : formatBytes(entry.size)),
            h('td', null, formatTime(entry.mtime)),
            h('td', { className: 'ssh-input--mono' }, entry.modeText === '' ? '-' : entry.modeText))))))
      ;

      const dialogNode = dialog === null
        ? null
        : h(Modal, {
          t,
          title: dialog.kind === 'mkdir'
            ? t('files.mkdirTitle')
            : (dialog.kind === 'rename'
              ? t('files.renameTitle', { name: dialog.entry.name })
              : t('files.deleteTitle', { name: dialog.entry.name })),
          onClose: () => {
            if (busyDialog) return;
            setDialog(null);
          },
        },
        dialog.kind === 'delete'
          ? h('p', { className: 'ssh-hint' }, t('files.deleteConfirm', { path: dialog.entry.path }))
          : h('label', { className: 'ssh-field' },
            h('span', { className: 'ssh-label' }, t('files.name')),
            h('input', {
              className: 'ssh-input',
              type: 'text',
              autoFocus: true,
              value: dialog.value ?? '',
              placeholder: t('files.newNamePlaceholder'),
              'data-dsh-field': 'files-dialog-name',
              onChange: (event) => setDialog({ ...dialog, value: event.target.value, error: '' }),
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                submitDialog(event.target.value);
              },
            })),
        dialog.error === '' || dialog.error === undefined
          ? null
          : h('p', { className: 'ssh-formError' }, dialog.error),
        h('div', { className: 'ssh-modalFoot' },
          h('span', { className: 'ssh-toolbarSpacer' }),
          h('button', {
            type: 'button',
            className: 'ssh-button',
            disabled: busyDialog,
            onClick: () => setDialog(null),
          }, t('common.cancel')),
          h('button', {
            type: 'button',
            className: dialog.kind === 'delete' ? 'ssh-button ssh-button--primary' : 'ssh-button ssh-button--primary',
            'data-dsh-action': 'files-dialog-confirm',
            disabled: busyDialog,
            onClick: () => submitDialog(dialog.value ?? ''),
          }, dialog.kind === 'delete' ? t('common.delete') : t('common.confirm'))));

      return h('div', { className: 'ssh-view', 'data-dsh-view': 'files' },
        toolbar,
        notice === null ? null : h('p', {
          className: notice.kind === 'error' ? 'ssh-notice ssh-notice--error' : 'ssh-notice ssh-notice--ok',
          'data-dsh-notice': notice.kind,
        }, notice.text),
        errorText === ''
          ? null
          : h('p', { className: 'ssh-notice ssh-notice--error', 'data-dsh-error': 'files' }, errorText),
        truncated === true
          ? h('p', { className: 'ssh-hint' }, t('files.truncated', { count: entries.length }))
          : null,
        uploadNodes,
        h('div', {
          className: 'ssh-fileArea',
          'data-drag': dragActive ? 'true' : 'false',
          onDragOver: (event) => {
            event.preventDefault();
            if (event.dataTransfer !== null && event.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'copy';
            setDragActive(true);
          },
          onDragEnter: (event) => {
            event.preventDefault();
            setDragActive(true);
          },
          onDragLeave: (event) => {
            if (event.target !== event.currentTarget) return;
            setDragActive(false);
          },
          onDrop: (event) => {
            event.preventDefault();
            setDragActive(false);
            if (event.dataTransfer === null || event.dataTransfer === undefined) return;
            uploadFiles(event.dataTransfer.files);
          },
        },
        h('div', { className: 'ssh-crumbs', 'data-dsh-crumbs': '1' }, crumbs.map((crumb, index) => h(React.Fragment, { key: crumb.path },
          index === 0 ? null : h('span', { className: 'ssh-crumbSep' }, '/'),
          h('button', {
            type: 'button',
            className: 'ssh-crumb',
            'data-dsh-crumb': crumb.path,
            onClick: () => navigate(crumb.path),
          }, crumb.name)))),
        h('div', {
          className: 'ssh-fileScroll',
          onDoubleClick: (event) => {
            if (event.target === event.currentTarget) setSelected(null);
          },
        }, canUseHost !== true
          ? h('p', { className: 'ssh-empty' }, t('files.noHost'))
          : body),
        dragActive ? h('div', { className: 'ssh-dropHint' }, t('files.dropHint')) : null),
        dialogNode,
        preview === null
          ? null
          : h(FilePreview, {
            t,
            hostId,
            preview,
            onClose: () => setPreview(null),
            onSave: (text) => savePreview(text),
            onPage: (offset) => readPage(preview.entry, offset),
            onDownload: () => startDownload(preview.entry),
            pageLines: PREVIEW_PAGE_LINES,
          }));
    }
    // @AI-End bN9dQ 20261104 DSH

    // @AI-Begin cP5fY 20261104 DSH
    /**
     * Preview drawer for one remote file: line-numbered text with editing and
     * paging, inline images, and a download hand-off for everything else.
     * @param props - `t`, `hostId`, `preview`, `onClose`, `onSave`, `onPage`,
     *                `onDownload` and `pageLines`.
     * @returns the drawer element.
     */
    function FilePreview({ t, hostId, preview, onClose, onSave, onPage, onDownload, pageLines }) {
      const [editing, setEditing] = React.useState(false);
      const [draft, setDraft] = React.useState('');
      const entry = preview.entry;

      React.useEffect(() => {
        setEditing(false);
        setDraft(typeof preview.text === 'string' ? preview.text : '');
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [entry.path, preview.text, preview.loading]);

      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [onClose]);

      const lines = typeof preview.text === 'string' ? preview.text.split('\n') : [];
      const startLine = Number(preview.offset) > 0 ? Number(preview.offset) : 1;
      const endLine = startLine + Math.max(0, lines.length - 1);
      const numbered = lines
        .map((line, index) => `${String(startLine + index).padStart(5, ' ')}  ${line}`)
        .join('\n');
      const canPrev = startLine > 1;
      const canNext = preview.totalLines !== null && endLine < preview.totalLines;
      const pageLabel = preview.totalLines === null
        ? t('files.previewPageUnknown', { from: startLine })
        : t('files.previewPage', { from: startLine, to: endLine, total: preview.totalLines });

      let content;
      if (preview.loading === true) {
        content = h('p', { className: 'ssh-empty' }, t('files.previewLoading'));
      } else if (preview.error !== '' && preview.error !== undefined) {
        content = h('p', { className: 'ssh-notice ssh-notice--error' }, preview.error);
      } else if (preview.mode === 'image') {
        content = h('img', {
          className: 'ssh-imagePreview',
          alt: entry.name,
          src: `${API.filesRaw}${queryString({ host: hostId, path: entry.path })}`,
        });
      } else if (preview.mode === 'binary') {
        content = h('div', { className: 'ssh-binaryBox' },
          h('p', { className: 'ssh-hint' }, t('files.previewBinary', { size: formatBytes(preview.size) })),
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--primary',
            'data-dsh-action': 'preview-download',
            onClick: () => onDownload(),
          }, t('files.previewDownload')));
      } else if (editing === true) {
        content = h('textarea', {
          className: 'ssh-textarea ssh-drawerEditor',
          value: draft,
          spellCheck: false,
          'data-dsh-field': 'preview-editor',
          onChange: (event) => setDraft(event.target.value),
        });
      } else {
        content = h('pre', { className: 'ssh-code', 'data-dsh-preview': 'text' }, numbered);
      }

      return h('div', {
        className: 'ssh-drawerBackdrop',
        'data-dsh-drawer': 'preview',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose();
        },
      },
      h('div', { className: 'ssh-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('files.previewTitle', { name: entry.name }) },
        h('div', { className: 'ssh-drawerHead' },
          h('h2', { className: 'ssh-drawerTitle', 'data-dsh-preview-title': entry.name }, t('files.previewTitle', { name: entry.name })),
          h('span', { className: 'ssh-drawerMeta' },
            `${entry.modeText === '' ? '' : `${entry.modeText} · `}${formatBytes(preview.size)}`),
          h('button', {
            type: 'button',
            className: 'ssh-modalClose',
            title: t('common.close'),
            'aria-label': t('common.close'),
            onClick: () => onClose(),
          }, '×')),
        h('div', { className: 'ssh-drawerBody' },
          preview.truncated === true ? h('p', { className: 'ssh-hint' }, t('files.previewTruncated')) : null,
          content),
        h('div', { className: 'ssh-drawerFoot' },
          preview.mode === 'text' && preview.loading !== true
            ? h(React.Fragment, null,
              h('button', {
                type: 'button',
                className: 'ssh-button',
                'data-dsh-action': 'preview-prev',
                disabled: canPrev !== true || editing === true,
                onClick: () => onPage(Math.max(0, startLine - pageLines)),
              }, t('files.previewPrev')),
              h('button', {
                type: 'button',
                className: 'ssh-button',
                'data-dsh-action': 'preview-next',
                disabled: canNext !== true || editing === true,
                onClick: () => onPage(endLine + 1),
              }, t('files.previewNext')),
              h('span', { className: 'ssh-hint', 'data-dsh-preview-page': '1' }, pageLabel))
            : null,
          h('span', { className: 'ssh-toolbarSpacer' }),
          preview.mode === 'text' && preview.loading !== true
            ? h('button', {
              type: 'button',
              className: 'ssh-button',
              'data-dsh-action': 'preview-edit',
              onClick: () => {
                if (editing === true) {
                  setEditing(false);
                  setDraft(typeof preview.text === 'string' ? preview.text : '');
                  return;
                }
                setDraft(typeof preview.text === 'string' ? preview.text : '');
                setEditing(true);
              },
            }, editing === true ? t('common.cancel') : t('files.previewEdit'))
            : null,
          editing === true
            ? h('button', {
              type: 'button',
              className: 'ssh-button ssh-button--primary',
              'data-dsh-action': 'preview-save',
              disabled: preview.saving === true,
              onClick: () => onSave(draft),
            }, preview.saving === true ? t('common.saving') : t('files.previewSave'))
            : null,
          h('button', {
            type: 'button',
            className: 'ssh-button',
            'data-dsh-action': 'preview-download-foot',
            onClick: () => onDownload(),
          }, t('common.download')))));
    }
    // @AI-End cP5fY 20261104 DSH

    // @AI-Begin dQ8gT 20261104 DSH
    /**
     * Host view: one card per configured host plus the create/edit dialog.
     * @param props - `t`, `hosts`, `loading`, `errorText`, `onRefresh` and `active`.
     * @returns the host view.
     */
    function HostsView({ t, hosts, loading, errorText, onRefresh, active }) {
      const [tests, setTests] = React.useState({});
      const [editor, setEditor] = React.useState(null);
      const [deleting, setDeleting] = React.useState(null);
      const [deleteBusy, setDeleteBusy] = React.useState(false);
      const [notice, setNotice] = React.useState(null);

      void active;

      /** Run `/hosts/test` for one host and keep the result on its card. */
      function testHost(host) {
        setTests((previous) => ({ ...previous, [host.id]: { busy: true, ok: null, message: '' } }));
        requestJson(API.hostTest, { method: 'POST', body: { id: host.id } })
          .then((body) => {
            setTests((previous) => ({
              ...previous,
              [host.id]: { busy: false, ok: true, message: describeTest(t, body) },
            }));
          })
          .catch((error) => {
            setTests((previous) => ({
              ...previous,
              [host.id]: { busy: false, ok: false, message: t('hosts.testFail', { error: messageOf(error) }) },
            }));
          });
      }

      /** Delete the host behind the confirmation dialog. */
      function confirmDelete() {
        if (deleting === null) return;
        const host = deleting;
        setDeleteBusy(true);
        requestJson(API.hostDelete, { method: 'POST', body: { id: host.id } })
          .then(() => {
            setDeleteBusy(false);
            setDeleting(null);
            setNotice({ kind: 'ok', text: t('hosts.deleted', { name: host.name }) });
            onRefresh();
          })
          .catch((error) => {
            setDeleteBusy(false);
            setDeleting(null);
            setNotice({ kind: 'error', text: t('hosts.deleteFailed', { error: messageOf(error) }) });
          });
      }

      const cards = hosts.map((host) => {
        const test = tests[host.id];
        return h('article', {
          key: host.id,
          className: 'ssh-hostCard',
          'data-dsh-host': host.id,
          'data-dsh-host-name': host.name,
        },
        h('div', { className: 'ssh-hostHead' },
          h('h3', { className: 'ssh-hostName' }, host.name),
          h('span', { className: 'ssh-badge', 'data-dsh-auth': host.auth }, t(`hosts.auth.${host.auth}`)),
          host.auth === 'password' && host.passwordConfigured !== true
            ? h('span', { className: 'ssh-badge ssh-badge--warn' }, t('hosts.noPassword'))
            : null),
        h('p', { className: 'ssh-hostAddress' },
          `${host.user === '' ? '' : `${host.user}@`}${host.host}:${host.port}`),
        host.tags.length === 0
          ? null
          : h('div', { className: 'ssh-chips' }, host.tags.map((tag) => h('span', { key: tag, className: 'ssh-chip' }, tag))),
        host.note === '' ? null : h('p', { className: 'ssh-hint' }, host.note),
        test === undefined || (test.busy !== true && test.message === '')
          ? null
          : h('p', {
            className: 'ssh-cardResult',
            'data-ok': test.busy === true ? 'pending' : String(test.ok === true),
            'data-dsh-host-test': host.id,
          }, test.busy === true ? t('common.testing') : test.message),
        h('div', { className: 'ssh-cardActions' },
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--sm',
            'data-dsh-action': 'host-test',
            'data-dsh-host-id': host.id,
            disabled: test !== undefined && test.busy === true,
            onClick: () => testHost(host),
          }, test !== undefined && test.busy === true ? t('common.testing') : t('common.test')),
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--sm',
            'data-dsh-action': 'host-edit',
            'data-dsh-host-id': host.id,
            onClick: () => setEditor({ host }),
          }, t('common.edit')),
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--sm ssh-button--danger',
            'data-dsh-action': 'host-delete',
            'data-dsh-host-id': host.id,
            onClick: () => setDeleting(host),
          }, t('common.delete'))));
      });

      const hostForm = editor === null
        ? null
        : h(HostFormModal, {
          t,
          host: editor.host,
          onClose: () => setEditor(null),
          onSaved: (name) => {
            setEditor(null);
            setNotice({ kind: 'ok', text: t('hosts.saved', { name }) });
            onRefresh();
          },
        });

      const deleteDialog = deleting === null
        ? null
        : h(Modal, {
          t,
          title: t('hosts.deleteTitle', { name: deleting.name }),
          onClose: () => {
            if (deleteBusy === true) return;
            setDeleting(null);
          },
        },
        h('p', { className: 'ssh-hint' }, t('hosts.deleteConfirm', { name: deleting.name })),
        h('div', { className: 'ssh-modalFoot' },
          h('span', { className: 'ssh-toolbarSpacer' }),
          h('button', {
            type: 'button',
            className: 'ssh-button',
            disabled: deleteBusy === true,
            onClick: () => setDeleting(null),
          }, t('common.cancel')),
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--primary',
            'data-dsh-action': 'host-delete-confirm',
            disabled: deleteBusy === true,
            onClick: () => confirmDelete(),
          }, deleteBusy === true ? t('common.saving') : t('common.delete'))));

      return h('div', { className: 'ssh-view', 'data-dsh-view': 'hosts' },
        h('div', { className: 'ssh-toolbar' },
          h('h2', { className: 'ssh-title', style: { fontSize: '15px' } }, t('hosts.title')),
          h('span', { className: 'ssh-toolbarSpacer' }),
          h('button', {
            type: 'button',
            className: 'ssh-button ssh-button--primary',
            'data-dsh-action': 'host-add',
            onClick: () => setEditor({ host: null }),
          }, t('hosts.add'))),
        notice === null
          ? null
          : h('p', {
            className: notice.kind === 'error' ? 'ssh-notice ssh-notice--error' : 'ssh-notice ssh-notice--ok',
            'data-dsh-notice': notice.kind,
          }, notice.text),
        errorText === '' ? null : h('p', { className: 'ssh-notice ssh-notice--error' }, errorText),
        loading === true && hosts.length === 0
          ? h('p', { className: 'ssh-empty' }, t('hosts.loading'))
          : (hosts.length === 0
            ? h(React.Fragment, null,
              h('p', { className: 'ssh-empty' }, t('hosts.empty')),
              h('p', { className: 'ssh-hint' }, t('hosts.emptyHint')))
            : h('div', { className: 'ssh-hostGrid', 'data-dsh-host-grid': '1' }, cards)),
        hostForm,
        deleteDialog);
    }
    // @AI-End dQ8gT 20261104 DSH

    // @AI-Begin eR3hV 20261104 DSH
    /**
     * Create/edit dialog for one host. The password is never echoed back: when the
     * store reports one, the field shows a placeholder and stays empty.
     * @param props - `t`, `host` (null for a new host), `onClose` and `onSaved`.
     * @returns the dialog element.
     */
    function HostFormModal({ t, host, onClose, onSaved }) {
      const initial = host === null
        ? {
          id: '',
          name: '',
          host: '',
          port: '22',
          user: 'root',
          auth: 'password',
          keyPath: '',
          password: '',
          passphrase: '',
          clearPassword: false,
          tags: '',
          note: '',
          passwordConfigured: false,
          passphraseConfigured: false,
        }
        : {
          id: host.id,
          name: host.name,
          host: host.host,
          port: String(host.port),
          user: host.user,
          auth: host.auth,
          keyPath: host.keyPath,
          password: '',
          passphrase: '',
          clearPassword: false,
          tags: host.tags.join(', '),
          note: host.note,
          passwordConfigured: host.passwordConfigured === true,
          passphraseConfigured: host.passphraseConfigured === true,
        };
      const [draft, setDraft] = React.useState(initial);
      const [errorText, setErrorText] = React.useState('');
      const [saving, setSaving] = React.useState(false);
      const [testing, setTesting] = React.useState(false);
      const [testResult, setTestResult] = React.useState(null);

      const patch = (changes) => setDraft((previous) => ({ ...previous, ...changes }));
      const dialogTitle = host === null ? t('hosts.form.new') : t('hosts.form.edit', { name: host.name });

      /** Persist the draft through `/hosts/save`. */
      function submit() {
        const name = draft.name.trim();
        const address = draft.host.trim();
        const port = Number(draft.port);
        if (name === '') {
          setErrorText(t('hosts.form.error.name'));
          return;
        }
        if (address === '') {
          setErrorText(t('hosts.form.error.host'));
          return;
        }
        if (Number.isInteger(port) !== true || port < 1 || port > 65535) {
          setErrorText(t('hosts.form.error.port'));
          return;
        }
        setSaving(true);
        setErrorText('');
        const body = {
          name,
          host: address,
          port,
          user: draft.user.trim(),
          auth: draft.auth,
          tags: splitTags(draft.tags),
          note: draft.note.trim(),
        };
        if (draft.id !== '') body.id = draft.id;
        if (draft.keyPath.trim() !== '') body.keyPath = draft.keyPath.trim();
        if (draft.password !== '') body.password = draft.password;
        if (draft.passphrase !== '') body.passphrase = draft.passphrase;
        if (draft.clearPassword === true) body.clearPassword = true;
        requestJson(API.hostSave, { method: 'POST', body })
          .then(() => {
            setSaving(false);
            onSaved(name);
          })
          .catch((error) => {
            setSaving(false);
            setErrorText(t('hosts.form.error.save', { error: messageOf(error) }));
          });
      }

      /** Test the saved host from inside the dialog (new hosts must be saved first). */
      function testConnection() {
        if (draft.id === '') {
          setTestResult({ ok: false, text: t('hosts.form.testFirstSave') });
          return;
        }
        setTesting(true);
        setTestResult(null);
        requestJson(API.hostTest, { method: 'POST', body: { id: draft.id } })
          .then((body) => {
            setTesting(false);
            setTestResult({ ok: true, text: describeTest(t, body) });
          })
          .catch((error) => {
            setTesting(false);
            setTestResult({ ok: false, text: t('hosts.testFail', { error: messageOf(error) }) });
          });
      }

      return h(Modal, { t, title: dialogTitle, wide: true, onClose: saving === true ? () => {} : onClose },
        h('form', {
          className: 'ssh-form',
          'data-dsh-form': 'host',
          onSubmit: (event) => {
            event.preventDefault();
            submit();
          },
        },
        h('div', { className: 'ssh-formGrid' },
          h('label', { className: 'ssh-field' },
            h('span', { className: 'ssh-label' }, t('hosts.form.name')),
            h('input', {
              className: 'ssh-input',
              type: 'text',
              autoFocus: true,
              value: draft.name,
              placeholder: t('hosts.form.namePlaceholder'),
              'data-dsh-field': 'host-name',
              onChange: (event) => patch({ name: event.target.value }),
            })),
          h('label', { className: 'ssh-field' },
            h('span', { className: 'ssh-label' }, t('hosts.form.host')),
            h('input', {
              className: 'ssh-input ssh-input--mono',
              type: 'text',
              value: draft.host,
              placeholder: '127.0.0.1',
              'data-dsh-field': 'host-address',
              onChange: (event) => patch({ host: event.target.value }),
            })),
          h('label', { className: 'ssh-field' },
            h('span', { className: 'ssh-label' }, t('hosts.form.port')),
            h('input', {
              className: 'ssh-input ssh-input--mono',
              type: 'number',
              min: 1,
              max: 65535,
              value: draft.port,
              'data-dsh-field': 'host-port',
              onChange: (event) => patch({ port: event.target.value }),
            })),
          h('label', { className: 'ssh-field' },
            h('span', { className: 'ssh-label' }, t('hosts.form.user')),
            h('input', {
              className: 'ssh-input ssh-input--mono',
              type: 'text',
              value: draft.user,
              placeholder: t('hosts.form.userPlaceholder'),
              'data-dsh-field': 'host-user',
              onChange: (event) => patch({ user: event.target.value }),
            })),
          h('label', { className: 'ssh-field' },
            h('span', { className: 'ssh-label' }, t('hosts.form.auth')),
            h('select', {
              className: 'ssh-select',
              value: draft.auth,
              'data-dsh-field': 'host-auth',
              onChange: (event) => patch({ auth: event.target.value, clearPassword: false }),
            }, AUTH_KINDS.map((kind) => h('option', { key: kind, value: kind }, t(`hosts.auth.${kind}`))))),
          draft.auth === 'key'
            ? h('label', { className: 'ssh-field ssh-field--wide' },
              h('span', { className: 'ssh-label' }, t('hosts.form.keyPath')),
              h('input', {
                className: 'ssh-input ssh-input--mono',
                type: 'text',
                value: draft.keyPath,
                placeholder: '~/.ssh/id_rsa',
                'data-dsh-field': 'host-key-path',
                onChange: (event) => patch({ keyPath: event.target.value }),
              }),
              h('span', { className: 'ssh-formHint' }, t('hosts.form.keyPathHint')))
            : null,
          draft.auth === 'password'
            ? h('label', { className: 'ssh-field' },
              h('span', { className: 'ssh-label' }, t('hosts.form.password')),
              h('input', {
                className: 'ssh-input',
                type: 'password',
                value: draft.password,
                autoComplete: 'new-password',
                placeholder: draft.passwordConfigured === true
                  ? t('hosts.form.passwordSaved')
                  : t('hosts.form.passwordPlaceholder'),
                'data-dsh-field': 'host-password',
                onChange: (event) => patch({ password: event.target.value }),
              }),
              draft.passwordConfigured === true
                ? h('label', { className: 'ssh-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.clearPassword === true,
                    'data-dsh-field': 'host-clear-password',
                    onChange: (event) => patch({ clearPassword: event.target.checked }),
                  }),
                  t('hosts.form.clearPassword'))
                : null)
            : null,
          draft.auth === 'key'
            ? h('label', { className: 'ssh-field' },
              h('span', { className: 'ssh-label' }, t('hosts.form.passphrase')),
              h('input', {
                className: 'ssh-input',
                type: 'password',
                value: draft.passphrase,
                autoComplete: 'new-password',
                placeholder: draft.passphraseConfigured === true
                  ? t('hosts.form.passphraseSaved')
                  : t('hosts.form.passphrase'),
                'data-dsh-field': 'host-passphrase',
                onChange: (event) => patch({ passphrase: event.target.value }),
              }))
            : null,
          h('label', { className: 'ssh-field' },
            h('span', { className: 'ssh-label' }, t('hosts.form.tags')),
            h('input', {
              className: 'ssh-input',
              type: 'text',
              value: draft.tags,
              'data-dsh-field': 'host-tags',
              onChange: (event) => patch({ tags: event.target.value }),
            }),
            h('span', { className: 'ssh-formHint' }, t('hosts.form.tagsHint'))),
          h('label', { className: 'ssh-field ssh-field--wide' },
            h('span', { className: 'ssh-label' }, t('hosts.form.note')),
            h('textarea', {
              className: 'ssh-textarea',
              rows: 2,
              value: draft.note,
              'data-dsh-field': 'host-note',
              onChange: (event) => patch({ note: event.target.value }),
            }))),
        errorText === '' ? null : h('p', { className: 'ssh-formError', 'data-dsh-error': 'host-form' }, errorText),
        testResult === null
          ? null
          : h('p', {
            className: testResult.ok === true ? 'ssh-notice ssh-notice--ok' : 'ssh-notice ssh-notice--error',
            'data-dsh-host-form-test': String(testResult.ok === true),
          }, testResult.text),
        h('div', { className: 'ssh-modalFoot' },
          h('button', {
            type: 'button',
            className: 'ssh-button',
            'data-dsh-action': 'host-form-test',
            disabled: testing === true || saving === true,
            onClick: () => testConnection(),
          }, testing === true ? t('common.testing') : t('common.test')),
          h('span', { className: 'ssh-toolbarSpacer' }),
          h('button', {
            type: 'button',
            className: 'ssh-button',
            disabled: saving === true,
            onClick: () => onClose(),
          }, t('common.cancel')),
          h('button', {
            type: 'submit',
            className: 'ssh-button ssh-button--primary',
            'data-dsh-action': 'host-form-save',
            disabled: saving === true,
          }, saving === true ? t('common.saving') : t('common.save')))));
    }
    // @AI-End eR3hV 20261104 DSH

    // @AI-Begin fS6kJ 20261104 DSH
    /** Tabs rendered in the panel header, in order; all stay mounted. */
    const TABS = [
      { id: 'terminal', label: 'tab.terminal' },
      { id: 'files', label: 'tab.files' },
      { id: 'hosts', label: 'tab.hosts' },
    ];

    /**
     * Render the whole SSH panel: header, the three tab views (TERMINAL / FILES /
     * HOSTS, all mounted and toggled with `display`) and the shared host list.
     * @param props - slot props; `t` comes from the registration's `locale`.
     * @returns the panel page.
     */
    function SshTerminalPage(props) {
      const t = translateOf(props);
      const [tab, setTab] = React.useState('terminal');
      const [hosts, setHosts] = React.useState([]);
      const [hostsLoading, setHostsLoading] = React.useState(true);
      const [hostsError, setHostsError] = React.useState('');
      const [hostId, setHostId] = React.useState('');
      const refreshRef = React.useRef(() => {});

      /** Reload `GET /hosts`; also reused by the host view after save/delete. */
      function refreshHosts() {
        setHostsLoading(true);
        setHostsError('');
        requestJson(API.hosts)
          .then((body) => {
            const list = Array.isArray(body.hosts)
              ? body.hosts.map(normalizeHost).filter((host) => host.id !== '')
              : [];
            setHosts(list);
            setHostsLoading(false);
          })
          .catch((error) => {
            setHostsLoading(false);
            setHostsError(t('hosts.error', { error: messageOf(error) }));
          });
      }

      refreshRef.current = refreshHosts;

      React.useEffect(() => {
        refreshRef.current();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      // Keep the shared host selection pointing at an existing host.
      React.useEffect(() => {
        if (hosts.length === 0) {
          if (hostId !== '') setHostId('');
          return;
        }
        if (hosts.some((host) => host.id === hostId) !== true) setHostId(hosts[0].id);
      }, [hosts, hostId]);

      const viewStyle = (id) => ({ display: tab === id ? 'flex' : 'none' });

      return h('section', {
        className: 'ssh-page',
        'data-dsh-panel': PANEL_ID,
        'aria-label': t('panel.title'),
      },
      h(PanelStyles),
      h('header', { className: 'ssh-head' },
        h('div', { className: 'ssh-headMain' },
          h('h1', { className: 'ssh-title' }, t('panel.title')),
          h('p', { className: 'ssh-subtitle' }, t('panel.subtitle'))),
        h('div', { className: 'ssh-toolbar' },
          hostsLoading === true
            ? h('span', { className: 'ssh-badge' }, t('common.loading'))
            : h('span', { className: 'ssh-badge', 'data-dsh-host-count': String(hosts.length) },
              `${hosts.length} · ${t('hosts.title')}`),
          h('button', {
            type: 'button',
            className: 'ssh-button',
            'data-dsh-action': 'hosts-refresh',
            disabled: hostsLoading === true,
            onClick: () => refreshRef.current(),
          }, t('common.refresh')))),
      h('div', { className: 'ssh-tabs', role: 'tablist', 'aria-label': t('panel.title') },
        TABS.map((item) => h('button', {
          key: item.id,
          type: 'button',
          role: 'tab',
          className: 'ssh-tab',
          'data-dsh-tab': item.id,
          'aria-selected': tab === item.id,
          onClick: () => setTab(item.id),
        }, t(item.label)))),
      hostsError === ''
        ? null
        : h('p', { className: 'ssh-notice ssh-notice--error', style: { margin: '10px clamp(16px,3vw,28px) 0' } }, hostsError),
      h('div', { className: 'ssh-views' },
        h('div', { className: 'ssh-viewWrap', 'data-dsh-tabPanel': 'terminal', style: viewStyle('terminal') },
          h(TerminalView, {
            t,
            hosts,
            hostId,
            onHostChange: (next) => setHostId(next),
            active: tab === 'terminal',
          })),
        h('div', { className: 'ssh-viewWrap', 'data-dsh-tabPanel': 'files', style: viewStyle('files') },
          h(FilesView, {
            t,
            hosts,
            hostId,
            onHostChange: (next) => setHostId(next),
            active: tab === 'files',
          })),
        h('div', { className: 'ssh-viewWrap', 'data-dsh-tabPanel': 'hosts', style: viewStyle('hosts') },
          h(HostsView, {
            t,
            hosts,
            loading: hostsLoading,
            errorText: '',
            onRefresh: () => refreshRef.current(),
            active: tab === 'hosts',
          }))),
      h('footer', { className: 'dst-foot' },
        h(VersionCard, { t })));
    }
    // @AI-End fS6kJ 20261104 DSH

    /** 本插件在版本中心里的名称。 */
    const VERSION_PLUGIN_NAME = 'dsh-ssh-terminal';
    /** 版本中心（dsh-plugin-groups）提供的同源路由前缀。 */
    const VERSION_API_BASE = '/api/dsh-plugin-groups/versions';

    /** 判断宿主返回值是否为普通对象。 */
    function isRecord(value) {
      return value !== null && typeof value === 'object';
    }

    /** 取一个对象里的数组字段；缺失或类型不符时返回空数组。 */
    function arrayOf(data, key) {
      if (data === null || typeof data !== 'object') return [];
      const value = data[key];
      return Array.isArray(value) ? value : [];
    }

    /** 取可用的 fetch 实现：浏览器优先 window.fetch，其余环境回退到全局 fetch。 */
    function versionFetcher() {
      if (typeof window !== 'undefined' && window !== null && typeof window.fetch === 'function') {
        return window.fetch.bind(window);
      }
      if (typeof fetch === 'function') return fetch.bind(globalThis);
      return null;
    }

    /**
     * 请求版本中心 JSON 路由。
     * @param suffix - `/list` 或 `/upgrade`。
     * @param options - `{ method, body }`。
     * @returns 解析后的响应体；HTTP 非 2xx 时抛出异常。
     */
    async function requestVersionJson(suffix, options) {
      const fetcher = versionFetcher();
      if (fetcher === null) throw new Error('fetch unavailable');
      const opts = isRecord(options) ? options : {};
      const method = typeof opts.method === 'string' ? opts.method : 'GET';
      const init = { method, credentials: 'same-origin', headers: { accept: 'application/json' } };
      if (opts.body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
      }
      const response = await fetcher(`${VERSION_API_BASE}${suffix}`, init);
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!isRecord(response) || response.ok !== true) {
        const status = isRecord(response) && typeof response.status === 'number' ? response.status : 0;
        const detail = isRecord(payload) && typeof payload.message === 'string' && payload.message !== ''
          ? payload.message
          : `HTTP ${status}`;
        const failure = new Error(detail);
        failure.status = status;
        throw failure;
      }
      return payload;
    }

    /** 版本升级运行态：放在组件外，面板关闭重开时升级中状态与结果不丢失。 */
    const versionUpgradeState = { phase: 'idle', message: '', version: '' };
    /** 订阅升级运行态变化的回调集合（同一时刻最多挂载一个版本卡片）。 */
    const versionUpgradeListeners = new Set();

    /** 更新升级运行态并通知已挂载的版本卡片。 */
    function publishVersionUpgrade(phase, message, version) {
      versionUpgradeState.phase = phase;
      versionUpgradeState.message = message;
      versionUpgradeState.version = version;
      versionUpgradeListeners.forEach((listener) => {
        try {
          listener(phase, message, version);
        } catch {
          // 单个监听器异常不应打断升级流程。
        }
      });
    }

    /**
     * 面板页脚里的插件版本卡片：展示本插件版本，有新版本时可一键升级。
     * 检测与升级由 dsh-plugin-groups 的版本中心路由完成，路由不可用时降级提示。
     */
    function VersionCard(props) {
      const t = translateOf(props);
      const [state, setState] = React.useState({ phase: 'loading', item: null });
      const [reload, setReload] = React.useState(0);
      const [upgrade, setUpgrade] = React.useState(() => ({
        phase: versionUpgradeState.phase,
        message: versionUpgradeState.message,
      }));

      React.useEffect(() => {
        const listener = (phase, message, version) => {
          setUpgrade({ phase, message });
          if (phase !== 'done') return;
          // 成功升级后先把旧条目改为已是最新，刷新期间按钮既不可见也不会被重复点击。
          setState((previous) => {
            if (!isRecord(previous.item)) return previous;
            const nextItem = Object.assign({}, previous.item, { hasUpdate: false });
            if (version !== '') nextItem.local = version;
            return { phase: 'refreshing', item: nextItem };
          });
          setReload((value) => value + 1);
        };
        versionUpgradeListeners.add(listener);
        return () => {
          versionUpgradeListeners.delete(listener);
        };
      }, []);

      React.useEffect(() => {
        let alive = true;
        setState((previous) => ({
          phase: previous.item === null ? 'loading' : 'refreshing',
          item: previous.item,
        }));
        // 刷新失败保留上一份可用结果；只有首次探测失败才降级为未启用。
        const fallback = (previous) => (isRecord(previous.item)
          ? { phase: 'ready', item: previous.item }
          : { phase: 'missing', item: null });
        requestVersionJson('/list', { method: 'GET' })
          .then((data) => {
            if (!alive) return;
            if (!isRecord(data) || data.ok !== true) {
              setState(fallback);
              return;
            }
            const plugins = arrayOf(data, 'plugins');
            const found = plugins.find((plugin) => isRecord(plugin) && plugin.name === VERSION_PLUGIN_NAME);
            setState({ phase: 'ready', item: found === undefined ? null : found });
          })
          .catch(() => {
            // 路由不存在（404）或请求异常时首次降级为「版本中心未启用」。
            if (!alive) return;
            setState(fallback);
          });
        return () => {
          alive = false;
        };
      }, [reload]);

      /** 二次确认后调用版本中心升级本插件；完成后由监听器刷新版本列表。 */
      const doUpgrade = () => {
        if (versionUpgradeState.phase === 'upgrading' || state.phase === 'refreshing') return;
        if (typeof window !== 'undefined' && typeof window.confirm === 'function'
          && window.confirm(t('version.confirm')) !== true) {
          return;
        }
        publishVersionUpgrade('upgrading', '', '');
        requestVersionJson('/upgrade', { method: 'POST', body: { name: VERSION_PLUGIN_NAME } })
          .then((data) => {
            const ok = isRecord(data) && data.ok === true;
            const message = isRecord(data) && typeof data.message === 'string' ? data.message : '';
            const version = isRecord(data) && typeof data.version === 'string' ? data.version : '';
            publishVersionUpgrade(ok ? 'done' : 'failed', message, ok ? version : '');
          })
          .catch((error) => {
            publishVersionUpgrade('failed', messageOf(error), '');
          });
      };

      const upgrading = upgrade.phase === 'upgrading';
      const refreshing = state.phase === 'refreshing';
      const resultTone = upgrade.phase === 'failed' ? 'error' : 'ok';
      const resultText = upgrade.phase === 'done'
        ? t('version.done') + (upgrade.message !== '' ? ` · ${upgrade.message}` : '')
        : (upgrade.phase === 'failed'
          ? t('version.failed') + (upgrade.message !== '' ? ` · ${upgrade.message}` : '')
          : '');

      if (state.phase === 'missing') {
        return h('div', { className: 'dst-version' },
          h('span', { className: 'dst-versionTitle' }, t('version.title')),
          h('span', { className: 'dst-versionState' }, t('version.centerMissing')),
          resultText !== ''
            ? h('span', { className: 'dst-versionMsg', 'data-tone': resultTone, role: resultTone === 'error' ? 'alert' : 'status' }, resultText)
            : null);
      }
      if (state.phase === 'loading') {
        return h('div', { className: 'dst-version' },
          h('span', { className: 'dst-versionTitle' }, t('version.title')),
          h('span', { className: 'dst-versionState' }, t('common.loading')));
      }

      const item = isRecord(state.item) ? state.item : null;
      const local = item !== null && typeof item.local === 'string' && item.local !== '' ? item.local : '—';
      const latest = item !== null && typeof item.latest === 'string' && item.latest !== '' ? item.latest : '—';
      const hasUpdate = item !== null && item.hasUpdate === true;
      const itemMessage = item !== null && typeof item.message === 'string' ? item.message : '';
      const failedCheck = item !== null && item.state === 'error';
      const checkDetail = failedCheck && itemMessage !== '' ? itemMessage : '';
      const noRelease = item === null || item.state === 'no-release' || latest === '—';
      const statusKind = failedCheck ? 'error' : (hasUpdate ? 'update' : (noRelease ? 'none' : 'ok'));
      const statusText = failedCheck
        ? t('version.checkFailed')
        : (hasUpdate ? t('version.hasUpdate') : (noRelease ? t('version.noRelease') : t('version.upToDate')));

      return h('div', { className: 'dst-version' },
        h('span', { className: 'dst-versionTitle' }, t('version.title')),
        h('span', { className: 'dst-versionItem' },
          t('version.local'), ' ', h('span', { className: 'dst-versionValue' }, local)),
        h('span', { className: 'dst-versionItem' },
          t('version.latest'), ' ', h('span', { className: 'dst-versionValue' }, latest)),
        h('span', { className: 'dst-versionState', 'data-state': statusKind }, statusText),
        checkDetail !== ''
          ? h('span', { className: 'dst-versionMsg', 'data-tone': 'error', role: 'alert' }, checkDetail)
          : null,
        resultText !== ''
          ? h('span', { className: 'dst-versionMsg', 'data-tone': resultTone, role: resultTone === 'error' ? 'alert' : 'status' }, resultText)
          : null,
        h('span', { className: 'dst-versionSpacer' }),
        hasUpdate
          ? h('button', {
            type: 'button',
            className: 'dst-versionBtn',
            disabled: upgrading || refreshing,
            'aria-busy': upgrading ? 'true' : undefined,
            onClick: doUpgrade,
          }, upgrading ? t('version.upgrading') : t('version.upgrade'))
          : null);
    }

    // @AI-Begin gT2wM 20261104 DSH
    /**
     * Sidebar glyph: a terminal window with a prompt caret; the sidebar owns the
     * label, so this only draws the 16x16 icon in `currentColor`.
     * @param props - the sidebar's requested icon edge.
     * @returns an inline SVG.
     */
    function SshTerminalIcon({ size }) {
      const edge = typeof size === 'number' && Number.isFinite(size) ? size : 16;
      return h('svg', {
        width: edge,
        height: edge,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 1.8, y: 2.6, width: 12.4, height: 10.8, rx: 1.6 }),
      h('path', { d: 'M4.3 6.1l1.9 1.9-1.9 1.9' }),
      h('path', { d: 'M8.4 10.2h3.2' }));
    }
    // @AI-End gT2wM 20261104 DSH

    // @AI-Begin hV7nQ 20261104 DSH
    /**
     * Mount the plugin surfaces: the client dictionary pair, the `main` panel and
     * its global sidebar entry (`order: 40`). The shell pairs the two by the id.
     * @param ctx - Client root context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ssh-terminal: dictionaries');
      boundTranslate = ctx.locale.bind(NS);
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      }, SshTerminalPage));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: PANEL_ORDER,
        locale: NS,
        label: () => (typeof boundTranslate === 'function' ? boundTranslate('panel.label') : fallbackTranslate('panel.label')),
      }, SshTerminalIcon));
    }
    // @AI-End hV7nQ 20261104 DSH

    return { inject: ['slots', 'locale', 'layout'], apply };
  },
});
