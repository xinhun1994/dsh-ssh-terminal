# CONTRACT — dsh-ssh-terminal（Linux SSH 终端 + 文件预览/传输 + AI 工具）

> 本文件是本次改动的唯一权威契约。Host 半、Client 半、测试三边都按它实现，出现冲突时以本文件为准。
> 日期：2026-11-04。AI 标记 TNAME 统一写 `DSH`，DATE 统一写北京时间当天 `20261104`。
> 每处新增/修改代码块都要成对 `@AI-Begin <5位字母数字ID> 20261104 DSH` / `@AI-End <同ID> 20261104 DSH`，
> 且只包住本轮真正改动的行（禁止包住整个方法/整个文件）。

## 0. 目标

一个自包含的 DSH 插件 `dsh-ssh-terminal`：

1. **终端**：在侧栏面板里连上 Linux 主机（SSH），得到可交互的 PTY 终端（xterm.js 渲染），
   可开多个会话、断线重连、调整大小。
2. **文件**：同一面板里浏览远端目录，**预览**文本/图片，**编辑并保存**文本，**上传/下载**（带进度），
   新建目录 / 重命名 / 删除。
3. **AI 可调用**：Host 半注册 14 个 `ssh_*` 工具，模型可以列主机、测连通、跑命令、开/读写/关闭终端会话、
   列目录、读文件、写文件、上传、下载、文件操作。
4. **安全**：密码 / 私钥口令只进 DSH 凭据存储；所有 HTTP 路由仅回环或 `trustedAddresses` 白名单来源 + 同源 + 方法校验 + 请求体上限。

## 1. 文件归属（禁止越界写别人的文件）

| 归属 | 文件 |
| --- | --- |
| Lead | `index.js`、`lib/store.js`、`lib/format.js`、`lib/http.js`、`package.json`、`cordis.patch.yml`、`icon.svg`、`README.md`、`vendor/**`、`verify/**`、`devLogs/**`、profile 安装配置 |
| ssh-core | `lib/ssh.js`、`lib/session.js`、`test/session.test.mjs`、`test/manual/ssh-core-smoke.mjs` |
| ssh-files | `lib/sftp.js`、`test/sftp.test.mjs`、`test/manual/sftp-smoke.mjs` |
| ssh-ui | `client.js`、`locale/zh.json`、`locale/en.json`、`test/panel/serve.mjs`、`test/panel/mock-api.js`、`test/panel/check-keys.mjs` |

不要写 `devLogs/`（Lead 统一写）。不要改别人的文件，需要改动先在消息里说明。

## 2. 目录与依赖

```
dsh-ssh-terminal/
  package.json            type: module，exports: "." / "./client" / "./locale/*.json" / "./icon" / "./package.json"
  cordis.patch.yml        bundle patch（insert 一行 id: ssh-terminal）
  icon.svg                16x16 stroke currentColor
  index.js                Host 半入口（tools + routes + 生命周期）
  client.js               Client 半入口（window.__ModuleLoader__.load）
  lib/store.js            主机清单 + 凭据
  lib/ssh.js              ssh2 连接池 / exec / probe / lease
  lib/session.js          PTY 会话（ring buffer + 订阅）
  lib/sftp.js             SFTP 文件操作 + 传输
  lib/format.js           工具结果文本渲染
  lib/http.js             路由围栏 / JSON 读写 / SSE helper
  locale/zh.json|en.json  插件清单里的中文/英文标题与说明
  vendor/xterm/           xterm.js / xterm.css / addon-fit.js（已就位，勿改）
  test/...
```

依赖（已装好，勿升级）：`ssh2@1.17.0`（`node_modules/ssh2`）、`@xterm/xterm@5.5.0`、
`@xterm/addon-fit@0.10.0`（后两者只作为 `vendor/xterm/` 的来源，运行时不从 node_modules 读）。

**运行时只用 Node 内置模块 + `ssh2`**。不要引入其它依赖。

## 3. Host 半：`lib/ssh.js`（ssh-core 负责）

```js
/**
 * @param {object} options
 * @param {(hostId: string) => Promise<{host,port,username,password?,privateKey?,passphrase?,readyTimeout?}>} options.resolveHost
 *        由 Lead 的 store 提供；抛错表示主机不存在/凭据缺失（错误信息是中文，可直接展示）
 * @param {{info, warn, error}} options.logger
 * @param {number} [options.idleMs]       空闲连接回收毫秒（默认 120000，0 = 不回收）
 * @param {number} [options.readyTimeoutMs] 建连超时（默认 20000）
 * @param {number} [options.keepaliveMs]  keepalive 间隔（默认 20000）
 * @returns {SshManager}
 */
export function createSshManager(options) -> {
  /** 借出一个已连通的连接（引用计数 +1）。必须 release()。 */
  async acquire(hostId) -> Lease,
  /** acquire + 自动 release，fn 抛错也 release。 */
  async withLease(hostId, fn) -> any,
  /** 一次性命令。cwd 非空时命令前面拼 `cd <cwd> && `（单引号转义）。 */
  async exec(hostId, { command, timeoutMs = 60000, cwd = '' }) -> ExecResult,
  /** 探活：连上后跑 `uname -s -r -m; echo "$(id -un)@$(hostname)"`。失败不抛，返回 ok:false。 */
  async probe(hostId) -> ProbeResult,
  /** 当前持有的连接数（health 用）。 */
  size() -> number,
  /** 关掉所有连接（插件卸载）。异步，全部 settle 后 resolve。 */
  async dispose() -> void,
}

// Lease
// { hostId, connection /* ssh2 Client */, async sftp(timeoutMs?) -> SFTPWrapper（同 lease 内缓存）,
//   release() }

// ExecResult
// { ok: boolean, code: number|null, signal: string, stdout: string, stderr: string,
//   durationMs: number, truncated: {stdout:boolean, stderr:boolean}, error: string }
// stdout/stderr 各上限 256KB（超出截断并置 truncated 标志，尾部保留 —— 保留头尾各 128KB）。
// 超时：结束 channel，返回 ok:false、error 中文「命令执行超时（Nms）」。
// 只有 code === 0 时 ok 为 true。

// ProbeResult
// { ok, message, latencyMs, serverVersion /* banner 里的软件版本，如 OpenSSH_7.4 */,
//   platform, hostname, user, error }
```

要求：

- 认证方式：`auth.kind` 为 `password` 用 `password`；`key` 用 `privateKey`（Buffer 或路径字符串都行，`resolveHost` 已读取内容）；
  `agent` 用 `agent: process.env.SSH_AUTH_SOCK`（拿不到时错误信息提示改用密码/私钥）。
- `acquire` 复用同一 hostId 的已有连接；连接 `close`/`error` 事件要把该 hostId 的池项移除。
- 并发安全：同一 hostId 并发 `acquire` 只能建一条 TCP 连接（用 pending Promise 合并）。
- 所有错误都转成中文可读消息（`Error` 对象，`message` 形如「连接 172.80.13.15:22 失败：Authentication failed」），
  保留原始错误到 `error.cause`。
- 不要 `console.log`；日志走 `options.logger`（可能为 null，调用前判空）。

## 4. Host 半：`lib/session.js`（ssh-core 负责）

```js
export function createSessionManager(options) -> SessionManager
// options: { ssh: SshManager, logger, maxSessions = 16, bufferBytes = 262144,
//            defaultCols = 120, defaultRows = 32 }

SessionManager = {
  /** 打开一个 PTY 会话（ssh2 conn.shell）。成功后立即返回快照，不等待提示符。 */
  async open({ hostId, cols, rows, term = 'xterm-256color', name = '' }) -> SessionSnapshot,
  /** 写入原始字符串（客户端输入，含 control 字符 / 方向键转义序列）。往已退出会话写返回 ok:false。 */
  async write(id, data) -> { ok: boolean, bytes: number, error: string },
  /** 调整远端窗口大小（cols/rows 夹到 20..500 / 5..200）。 */
  async resize(id, cols, rows) -> { ok: boolean, cols: number, rows: number },
  /** 读缓冲：since = 上次返回的 cursor（字节计数游标，0/undefined 表示从头给的最近一屏）。 */
  read(id, { since, maxBytes = 65536 } = {}) -> {
    data: string, cursor: number, dropped: boolean,   // dropped=true 表示 since 太旧，中间有丢失
    status: 'connected'|'exited'|'closed', exited: boolean, exitCode: number|null, createdAt, hostId, cols, rows, name
  },
  /** 订阅实时输出：fn({ type: 'data'|'exit'|'close', data?, cursor?, exitCode? })，返回退订函数。 */
  subscribe(id, fn) -> () => void,
  /** 主动关闭（发 exit + channel.end，2s 后强杀连接通道）。幂等。 */
  async close(id, reason = '') -> { ok: boolean },
  /** 全部会话快照（不含缓冲内容）。 */
  list() -> SessionSnapshot[],
  /** sessionId -> 会话是否存在 */
  has(id) -> boolean,
  async dispose() -> void,
}

// SessionSnapshot
// { id: string, hostId: string, name: string, cols: number, rows: number,
//   status: 'connected'|'exited'|'closed', exitCode: number|null,
//   pid: number|null /* ssh2 没给就 null */, createdAt: number, cursor: number }
```

要求：

- `id` 用 `'s' + 8 位十六进制随机`。
- 输出缓冲是**环形文本缓冲**：保留最近 `bufferBytes` 字节（按字节截断，注意不要把多字节 UTF-8 切坏——
  用 Buffer 存，按字节裁剪，读取时 `toString('utf8')`，裁剪点向前找 UTF-8 起始字节）。
- `cursor` 是自会话建立以来累计写入的字节数（单调递增）。`read({since})` 返回 `since` 之后的输出；
  `since` 早于当前可回溯起点时从最早可读处开始并置 `dropped:true`。
- 会话退出：远端 shell 关闭 → status `exited`，通知订阅者，但**保留缓冲**，等 `close()` 或 15 分钟空闲回收。
- 不要阻塞 Host 事件循环；不要 `console.log`。
- 会话与连接的关系：会话自己持有一条 ssh2 连接（`ssh.acquire(hostId)` 得到 lease，会话期间不 release），
  `close()` 里 release。这样终端会话不受 exec 连接池回收影响。

## 5. Host 半：`lib/sftp.js`（ssh-files 负责）

```js
export function createFileService(options) -> FileService
// options: { ssh: SshManager, logger, maxPreviewBytes = 262144, maxListEntries = 2000 }

FileService = {
  async list(hostId, dir) -> {
    path: string, parent: string, entries: FileEntry[], truncated: boolean, total: number, error: string
  },
  async stat(hostId, path) -> FileEntry | { error },
  /** 文本预览：binary 检测（前 8KB 有 NUL 或非 UTF-8 比例过高）。行号从 1 开始，offset 是起始行号。 */
  async readText(hostId, path, { offset = 0, limit = 2000, maxBytes } = {}) -> {
    path, size, modeText, mtime, binary: boolean, encoding: 'utf-8'|'binary',
    offset, limit, totalLines: number|null, text: string, truncated: boolean, error: string
  },
  /** 整文件覆盖写（UTF-8）。原子性尽力而为：先写 <path>.dsh-tmp-<rand>，再 rename。 */
  async writeText(hostId, path, text) -> { ok, path, size, error },
  async mkdir(hostId, path) -> { ok, error },
  /** recursive 时需要自己递归删除（SFTP rmdir 不支持递归）。 */
  async remove(hostId, path, { recursive = false } = {}) -> { ok, removed: number, error },
  async rename(hostId, from, to) -> { ok, error },
  /** HTTP 下载用：返回 sftp 读流 + 元信息。调用方负责 destroy / lease 释放。 */
  async openReadStream(hostId, path) -> { lease, stream, size, modeText, mtime, error },
  /** HTTP 上传用：返回可写流，调用方 pipe 结束后 await finished。 */
  async openWriteStream(hostId, path, { overwrite = true } = {}) -> { lease, stream, done: Promise<{ok,size,error}> , error },
  /** 本地文件 <-> 远端（AI 工具 ssh_upload / ssh_download）。本地路径读写用 node:fs。 */
  async uploadLocal(hostId, localPath, remotePath, { overwrite = true } = {}) -> { ok, bytes, remotePath, error },
  async downloadLocal(hostId, remotePath, localPath, { overwrite = true } = {}) -> { ok, bytes, localPath, error },
  async dispose() -> void,
}

// FileEntry
// { name, path, type: 'file'|'dir'|'link', size: number, mode: number, modeText: string /* -rw-r--r-- */,
//   mtime: number /* ms */, uid: number, gid: number }
```

要求：

- 所有路径必须是**绝对路径**，否则报「路径必须是绝对路径」；`path` 里 `..` 不额外限制（远端本来就有权限）。
- 列目录失败（不存在 / 无权限）返回 `{ entries: [], error: '中文原因' }`，不抛。
- 权限位转文本（`-rw-r--r--`、`drwxr-xr-x`、`lrwxrwxrwx`）。
- 用 `lease.sftp()`；每次操作结束 `lease.release()`；流式接口把 lease 交给调用方释放。
- 单文件上限：预览 `maxPreviewBytes`，上传/下载不设上限但按 64KB 分块。
- 不要 `console.log`。

## 6. Host 半：`lib/store.js`（Lead 负责）

```js
export function createHostStore({ file, credentials, logger, defaults }) -> {
  async list() -> PublicHost[],                  // 不含密码，含 passwordConfigured/passphraseConfigured
  async get(idOrName) -> HostRecord,             // 完整记录（含 auth 元数据，不含密码明文）
  async resolve(idOrName) -> { hostId, name, host, port, username, password?, privateKey?, passphrase?, readyTimeout? },
  async save(input) -> PublicHost,               // password/passphrase 非空才写凭据；clearPassword 清除
  async remove(idOrName) -> { ok },
  passwordStatus(idOrName) -> { configured, source },
  async importLegacy(file2) -> { imported: number },
  path() -> string,
}
```

- 默认 `file = <DSH_HOME>/dsh-ssh-terminal/hosts.json`，`DSH_HOME` 缺省 `~/.dsh`。
- 凭据 ref：`DSH_SSH_<ID大写>_PASSWORD`、`DSH_SSH_<ID大写>_PASSPHRASE`；`credentials` 服务可能为 null（测试时），
  此时退化为内存 Map（不落盘）。
- 原子写（临时文件 + rename），POSIX 下 600，损坏文件备份 `.corrupt-<ts>.json` 后重建。
- **一次迁移**：当本插件 store 文件不存在时，若 `<DSH_HOME>/dsh-ssh.json` 存在且形如
  `{hosts:[{alias|name, host, port, user, auth:{kind,password}}]}`，导入其中的主机（密码写进凭据存储），
  原文件不动。迁移只在首次（文件不存在）发生。

## 7. Host 半：`index.js` 的路由与工具（Lead 负责）

路由前缀 `/api/dsh-ssh-terminal`，全部仅回环（`127.0.0.1`/`::1`/`::ffff:127.0.0.1`）或配置的 `trustedAddresses` 白名单来源 + Host 同源 + 方法校验，
任何未捕获异常 → 500 `{ok:false,error}`。
<!-- @AI-Begin Wc5t8 20261217 Claude Code -->
`isTrustedRequest(req, trustedAddresses = [])`：来源地址先归一化（去空白、去 `%zone`、小写、IPv4-mapped IPv6 还原为点分 IPv4）；回环或命中 `trustedAddresses` 任一精确 IPv4/IPv6 或 IPv4 CIDR 规则才可信，空串/非字符串/非法规则忽略（fail closed），IPv6 不支持 CIDR。`Host` 必须可解析；`Host` 主机名为非回环时，仅当来源命中 `trustedAddresses` 才放行（回环来源 + 非回环 Host 仍拒绝）；`sec-fetch-site: cross-site` 一律拒绝；`Origin` 存在时必须与 `Host` 完全一致（含端口）；绝不读取 `X-Forwarded-For`。`trustedAddresses` 为空/缺省时行为与旧版完全一致。`guardRoute(options, handler)` 的 `options.trustedAddresses` 透传给 `isTrustedRequest`，`index.js` 中所有路由（含静态资源路由）均传入 `state.config.trustedAddresses`；`normalizeConfig` 对非数组回落 `[]`，只保留字符串并 trim、去空串。

配置示例（`cordis.patch.yml`）：

```yaml
- insert:
    - id: ssh-terminal
      name: 'dsh-ssh-terminal'
      config:
        trustedAddresses:
          - '100.64.0.0/10'
          - '192.168.1.50'
```

对应测试见 `test/host.test.mjs`（`isTrustedRequest` 白名单语义与路由放行/拒绝断言）。
<!-- @AI-End Wc5t8 20261217 Claude Code -->

| 方法 | 路径 | body/query | 200 响应 |
| --- | --- | --- | --- |
| GET | `/health` | – | `{ok,plugin,version,uptimeMs,hosts,sessions,store,sshAvailable,warnings[]}` |
| GET | `/hosts` | – | `{ok, hosts: PublicHost[]}` |
| POST | `/hosts/save` | `{id?,name,host,port,user,auth,keyPath?,password?,passphrase?,clearPassword?,tags?,note?}` | `{ok, host}` |
| POST | `/hosts/delete` | `{id}` | `{ok}` |
| POST | `/hosts/test` | `{id}` | `{ok, message, latencyMs, serverVersion, platform, hostname, user}` |
| POST | `/terminal/open` | `{host, cols?, rows?, name?}` | `{ok, session: SessionSnapshot, banner}` |
| POST | `/terminal/input` | `{session, data}` | `{ok, bytes}` |
| POST | `/terminal/resize` | `{session, cols, rows}` | `{ok}` |
| POST | `/terminal/close` | `{session}` | `{ok}` |
| GET | `/terminal/sessions` | – | `{ok, sessions: SessionSnapshot[]}` |
| GET | `/terminal/stream` | `?session=&host=&cols=&rows=&since=` | SSE（见下） |
| GET | `/files/list` | `?host=&path=` | `{ok, path, parent, entries, truncated, total}` |
| GET | `/files/read` | `?host=&path=&offset=&limit=` | `{ok, ...readText}` |
| POST | `/files/write` | `{host, path, text}` | `{ok, path, size}` |
| GET | `/files/raw` | `?host=&path=&download=1` | 二进制流；`content-type` 按扩展名猜（`image/*` 内联，其它 `application/octet-stream`）；`?download=1` 带 `content-disposition: attachment` |
| POST | `/files/upload` | query `?host=&path=&overwrite=1`，body = 原始字节 | `{ok, path, size}` |
| POST | `/files/mkdir` | `{host, path}` | `{ok}` |
| POST | `/files/remove` | `{host, path, recursive?}` | `{ok, removed}` |
| POST | `/files/rename` | `{host, from, to}` | `{ok}` |
| GET | `/asset/xterm.js` `/asset/xterm.css` `/asset/addon-fit.js` | – | 静态文件（`vendor/xterm/`），`cache-control: public, max-age=86400`，`content-type` 正确 |

错误响应统一 `{ok:false,error:'中文'}`，状态码：参数非法 400、找不到 404、越权/未授权 403、动作失败 409/500 视情况。

**SSE `/terminal/stream`**：`text/event-stream`，先发 `event: hello` + `data: {session, cursor}`（带 `retry: 3000`），
再持续 `event: data` + `data: {data,cursor}`，`event: exit` + `data:{exitCode}`，`event: error`。
心跳 `: ping\n\n` 每 15s。`req.on('close')` 退订并关会话还是保留会话？**保留**（面板刷新不该杀远端 shell），
只有显式 `/terminal/close` 或空闲回收才关。`?since=` 给了就先补发该游标之后的缓冲。
`?host=&cols=&rows=` 且没有 `?session=` 时，先 `open` 一个新会话，把新会话快照放进 hello。

**AI 工具（14 个，名字前缀 `ssh_`）**：参数 schema 必须落在 dsh-tools 支持的子集内
（`type/properties/required/additionalProperties/items/enum/const/description/title`，**不要用** `minimum/maximum/format/default`）。
每个工具都要 `output.schema` + `output.render`，`render` 返回模型可见中文文本（用 `lib/format.js`）。

1. `ssh_list_hosts()` → `{hosts:[{id,name,host,port,user,auth,tags,note,passwordConfigured}]}`
2. `ssh_test_connection(host)` → `{ok,message,latencyMs,serverVersion,platform,hostname,user}`
3. `ssh_exec(host,command,timeoutMs?,cwd?)` → `{ok,code,signal,stdout,stderr,durationMs,truncated}`
4. `ssh_terminal_open(host,cols?,rows?,name?)` → `{sessionId,hostId,name,cols,rows,status,banner}`
5. `ssh_terminal_send(sessionId,text,submit?,waitMs?)` → `{ok,output,cursor,status,exited,waitMs}`
   （写入后等 `min(waitMs,10000)` 毫秒或输出静默 400ms，返回这段新增输出）
6. `ssh_terminal_read(sessionId,since?,maxBytes?)` → `{output,cursor,dropped,status,exited,exitCode}`（不等待，立即返回）
7. `ssh_terminal_close(sessionId)` → `{ok}`
8. `ssh_terminal_list()` → `{sessions:[SessionSnapshot]}`
9. `ssh_list_dir(host,path)` → `{path,entries:[{name,type,size,modeText,mtime}],total,truncated}`
10. `ssh_read_file(host,path,offset?,limit?,maxBytes?)` → `{path,size,binary,text,offset,limit,totalLines,truncated}`
11. `ssh_write_file(host,path,text,confirm)` → 需要 `confirm:true`，否则报错并说明；返回 `{ok,path,size}`
12. `ssh_upload(host,localPath,remotePath,overwrite?)` → `{ok,bytes,remotePath}`
13. `ssh_download(host,remotePath,localPath,overwrite?)` → `{ok,bytes,localPath}`
14. `ssh_file_op(host,op,path,to?,recursive?,confirm?)`，`op ∈ {mkdir,remove,rename,stat}`；
    `remove` 需要 `confirm:true`。

工具里 `host` 参数接受主机 **id 或 name**（大小写不敏感）。

## 8. Client 半：`client.js`（ssh-ui 负责）

入口照 `dsh-plugin-groups/client.js`：

```js
window.__ModuleLoader__.load({
  id: 'dsh-ssh-terminal',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    ...
    return { inject: ['slots', 'locale', 'layout'], apply };
  },
});
```

- `NS = 'dsh-ssh-terminal'`，`PANEL_ID = 'ssh-terminal'`，侧栏 `order: 40`；
  `ctx.slots.inject('main', …)` 注册 `main` 面板（`key: PANEL_ID`），`ctx.slots.inject('sidebar.panellist', …)`
  注册侧栏行（`id: PANEL_ID`、`order: 40`、`label: () => t('panel.label')`、图标自绘 16x16 SVG）。
- 面板根节点带 `data-dsh-panel="ssh-terminal"`；样式用注入 `<style data-dsh-plugin-css="dsh-ssh-terminal">` +
  `--dsw-alias-*` 主题变量（参考其它插件的 CSS 写法），不要引入外部 CSS 依赖。
- 三个视图 tab（都保持挂载，用 `display` 切换）：**终端** / **文件** / **主机**。

### 8.1 终端视图

- 顶部工具条：主机下拉（来自 `GET /hosts`）、连接/断开、清屏、字号 +/−、状态徽标（已连接/连接中/已断开/错误）。
- 渲染：动态加载 `GET /asset/xterm.css`（`<link>`）+ `GET /asset/xterm.js` + `/asset/addon-fit.js`（`<script>`，只注入一次，`Promise` 缓存）。
  然后 `new window.Terminal({fontFamily, fontSize, theme, cursorBlink:true, scrollback:5000})`，
  `new window.FitAddon.FitAddon()`，`term.open(container)`，`fit.fit()`。
  **必须**处理加载失败：`window.Terminal` 拿不到时降级成只读 `<pre>` 日志（把 ANSI 粗略剥掉）+ 一行输入框，
  并在工具条显示「终端组件加载失败，已降级」。
- 数据：连上就 `new EventSource('/api/dsh-ssh-terminal/terminal/stream?host=<id>&cols=&rows=&since=')`；
  `event: data` → `term.write(JSON.parse(e.data).data)`；`hello` → 记录 sessionId 并显示 banner；
  `exit` → 显示退出信息并标记断开；`error` → 提示。
- 输入：`term.onData(d => POST /terminal/input {session, data})`；`term.onResize(({cols,rows}) => POST /terminal/resize)`。
- 断开/页面卸载：`EventSource.close()`，可选 `POST /terminal/close`（工具条「断开」按钮才关会话，
  切 tab / 刷新只关 SSE）。重连按钮重新开流。
- 用户粘贴走 xterm 自身实现即可。

### 8.2 文件视图

- 顶部：主机下拉（与终端共享选择）、路径面包屑（可点）、路径输入框（回车跳转）、刷新、上一级、
  新建目录、上传（`<input type=file multiple>` + 拖拽到列表区）、下载当前选中、删除、重命名。
- 列表：表头 名称/大小/修改时间/权限；目录在前、文件在后，按名称排序；双列最小。
  行点击选中，双击目录进入、双击文本文件打开预览。
- 预览抽屉（右侧或居中弹层）：标题=文件名 + 关闭；
  - 文本（`/files/read` 返回 `binary:false`）：等宽 `<pre>` 显示行号 + 内容，带「编辑」开关（textarea）、
    「保存」（`POST /files/write`）、偏移翻页（上一页/下一页，一次 2000 行）；
  - 图片（扩展名 png/jpg/jpeg/gif/webp/bmp/svg）：`<img src="/files/raw?host=&path=">`；
  - 二进制/其它：显示大小与「下载」按钮（`/files/raw?...&download=1`）。
- 传输：上传用 `XMLHttpRequest` 拿到 `upload.onprogress`，显示进度条（单个 + 总体），失败提示中文；
  下载用隐藏 `<a download>` 或 `fetch`+Blob（大文件用 `a[href]` 让浏览器直下），显示「已开始下载」。
  上传/下载完成后自动刷新列表。
- 删除要二次确认；重命名弹输入框；新建目录弹输入框。

### 8.3 主机视图

- 卡片列表：名称 + `user@host:port` + auth 徽标 + 标签 + 「测试 / 编辑 / 删除」；
  未配置密码时提示「未配置密码」。
- 新增/编辑：居中弹窗（遮罩、Esc 关闭）、字段 名称/地址/端口/用户名/认证方式(密码|私钥|agent)/
  密码(已有则 placeholder「已配置，留空不修改」)/私钥路径/私钥口令/标签(逗号分隔)/备注；
  保存调 `/hosts/save`；「测试连接」在弹窗里也可用（先保存再测，或提示先保存）。
- 删除二次确认。

### 8.4 文案

`ctx.locale.register(NS, {zh, en})`，两套 key 必须完全一致；`locale/zh.json`、`locale/en.json` 是插件清单元数据
（`{name, description}`），文案键放 client.js 内部字典。

## 9. 测试与验收

- `node --check index.js`、`node --check client.js`、`node --check lib/*.js` 全通过。
- `test/session.test.mjs`（ssh-core）：假 ssh2（可注入的 fake connection）验证 ring buffer 游标/裁剪、
  `read({since})` 语义、订阅推送、退出状态、dispose。
- `test/sftp.test.mjs`（ssh-files）：假 lease/sftp 验证 list/readText（binary 检测、行偏移）/writeText（临时文件 + rename）/
  remove 递归/权限位文本/错误路径。
- `test/panel/check-keys.mjs`（ssh-ui）：zh/en 键集相等；静态断言 client.js 里注册了 `main` 与 `sidebar.panellist`、
  `data-dsh-panel="ssh-terminal"`、xterm 资源地址。
<!-- @AI-Begin Wc5t8 20261217 Claude Code -->
- `test/host.test.mjs`（21）：工具与路由注册、主机增删改查与凭据迁移、脱敏、路由栅栏（非回环 403/方法 405/坏 JSON 400）、
  `trustedAddresses` 白名单语义（回环/精确/CIDR/IPv4-mapped/cross-site/非法规则/回环来源配非回环 Host）与 `apply()` 路由放行验证。
<!-- @AI-End Wc5t8 20261217 Claude Code -->
- `test/panel/serve.mjs`（ssh-ui）：纯静态预览服务器（无 DSH），mock 全部 API + 用假 SSE 周期性推伪终端输出，
  浏览器可直接看面板三视图；`node test/panel/serve.mjs --port 47910`。
- `test/manual/*-smoke.mjs`：真实 Linux 主机（`~/.dsh/dsh-ssh.json` 里的 172.80.13.15，root）端到端冒烟，
  只在本机手动跑，不放进 `npm test`。
- Lead 负责：挂进 desktop profile（`verify/mount-plugin.mjs`）、隔离 DSH 实例浏览器验证并截图、README、devLogs。

## 10. 约定

- 代码注释中文/英文都可，但**新增/修改块必须带成对 AI 标记**（见文件头规则）。
- 不用 `console.log`（测试脚本除外）；日志走 `logger`。
- 所有面向用户的错误信息用中文，且要能指导下一步动作。
- 不要 `git commit`；不要改 `~/.dsh` 下的东西（Lead 统一处理）。
