<!-- @AI-Begin rD4mZ 20261104 DSH -->
# dsh-ssh-terminal · Linux SSH 终端插件

把 Linux 主机接进 DeepSeek Harness：**侧栏面板**里开交互式 PTY 终端、浏览/预览/编辑远端文件、上传下载；同一套能力同时做成 **14 个 `ssh_*` 工具**，AI 可以直接叫你连主机跑命令、读写文件。

- Host 半：`index.js` + `lib/`（ssh2 连接池、PTY 会话、SFTP 文件服务、主机清单与凭据、22 条 HTTP 路由）
- Client 半：`client.js`（侧栏「SSH 终端」入口 + 终端/文件/主机三视图，xterm 由插件自带、离线可用）
- 依赖：`ssh2@1.17.0`（运行时）、`@xterm/xterm@5.5.0` + `@xterm/addon-fit@0.10.0`（已 vendor 到 `vendor/xterm/`，不依赖 CDN）

## 1. 能力

| 能力 | 面板 | AI 工具 |
| --- | --- | --- |
| 主机管理（增删改查 / 测试连接） | 「主机」页签 | `ssh_list_hosts`、`ssh_test_connection` |
| 一次性命令 | — | `ssh_exec` |
| 交互式 PTY 终端（cd/export/前台程序跨调用保持） | 「终端」页签（xterm） | `ssh_terminal_open/send/read/close/list` |
| 目录浏览 | 「文件」页签 | `ssh_list_dir` |
| 文本预览 / 编辑 | 双击文件预览、切「编辑」保存 | `ssh_read_file`、`ssh_write_file` |
| 上传 / 下载 | 上传按钮 + 进度、下载按钮 | `ssh_upload`、`ssh_download` |
| 目录/文件操作 | 新建目录、重命名、删除 | `ssh_file_op`（stat/mkdir/rename/remove） |

## 2. 安装

插件是本地 bundle，挂进 profile 即可（DSH 启动时按 node 解析规则从 profile 的 `node_modules` 找 bundle，不需要跑 pnpm）：

```powershell
# 挂到正在用的 profile（例如 desktop），幂等
node verify/mount-plugin.mjs "$env:USERPROFILE\.dsh\profiles\desktop" dsh-ssh-terminal "D:\ai-product\dsh-plugins\dsh-ssh-terminal"
# 卸载：末尾加 --remove
```

脚本会做三件事：`node_modules/dsh-ssh-terminal` 建 junction、`package.json` 里写 `"dsh-ssh-terminal": "link:<插件目录>"`、`dsh.profile.bundles` 追加 `dsh-ssh-terminal`。
**首次新增 bundle 需要重启该 profile 的实例**（或由 HMR 重新组合）后生效；已验证 HMR 组合后无需重启也能挂上（`GET /api/dsh-ssh-terminal/health` 返回 200 即表示 Host 半已挂载）。

## 3. 首次使用

1. 打开侧栏「SSH 终端」→「主机」→「新增主机」，填名称、地址、端口、用户名、认证方式（密码 / 私钥 / ssh-agent），保存。
2. 密码与私钥口令**不会**写进主机清单，而是存进 DSH 的 `credentials` 服务（`DSH_SSH_<ID>_PASSWORD` / `_PASSPHRASE`）；清单里只有 `passwordConfigured: true/false`。
3. 若本机已有旧版 `~/.dsh/dsh-ssh.json`，插件首次启动会**一次性导入**其中的主机与密码（原文件不改动），health 路由的 `warnings` 里会留一条导入记录。
4. 回「终端」页签选主机点「连接」，即可交互；「文件」页签可在同一主机上浏览/预览/上传/下载。

## 4. AI 工具（14 个）

| 工具 | 说明 | 关键点 |
| --- | --- | --- |
| `ssh_list_hosts` | 列出已配置主机 | 只返回 `passwordConfigured`，绝不含明文密钥 |
| `ssh_test_connection` | 测试连通 | 建连即返回；报登录用户、主机名、平台、SSH 版本、耗时 |
| `ssh_exec` | 执行一条命令 | 返回退出码/stdout/stderr，各流 256KB 上限（保留首尾）、`truncated`；超时立即返回 |
| `ssh_terminal_open` | 打开持久 PTY | 返回 `sessionId` 与初始输出；会话跨工具调用保留状态 |
| `ssh_terminal_send` | 写文本（可回车）并等回显 | 等待是"安静即返回"，慢命令靠 `read` 续读 |
| `ssh_terminal_read` | 按游标读输出 | `since` 传上次 `cursor`，只取增量 |
| `ssh_terminal_close` | 关闭会话 | 释放远端 shell 与连接租约 |
| `ssh_terminal_list` | 列出会话 | id / 主机 / 尺寸 / 状态 / 打开时间 |
| `ssh_list_dir` | 列目录 | 目录在前，含大小、权限文本、修改时间 |
| `ssh_read_file` | 读文本（预览） | 自动判二进制；`offset` 是 **1 基起始行号**，`limit` 上限 5000 行 |
| `ssh_write_file` | 整文件写入 | 需 `confirm:true`；先写临时文件再 rename |
| `ssh_upload` / `ssh_download` | 本机 ↔ 远端传输 | 目标已存在默认覆盖，需 `overwrite:false` 才拒绝 |
| `ssh_file_op` | stat / mkdir / rename / remove | 删除需 `confirm:true`，删目录需 `recursive:true` |

## 5. HTTP 路由（`/api/dsh-ssh-terminal`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 挂载探针：200 表示 Host 半已挂载（含主机数/会话数/清单路径/告警） |
| GET | `/hosts` | 主机列表（已脱敏） |
| POST | `/hosts/save` | 新增或修改主机（`id` 为空即新增；密码可选传入） |
| POST | `/hosts/delete` | 删除主机并清理其凭据 |
| POST | `/hosts/test` | 测试连通 |
| POST | `/terminal/open` | 打开会话（`host/cols/rows/name`） |
| GET | `/terminal/stream` | **SSE**：`hello`/`data`/`exit`/`error`，15s `: ping` 心跳；刷新页面重连不会杀远端 shell |
| POST | `/terminal/input` | 写按键（`session/data`） |
| POST | `/terminal/resize` | 调整窗口（`session/cols/rows`） |
| POST | `/terminal/close` | 关闭会话 |
| GET | `/terminal/sessions` | 会话列表 |
| GET | `/files/list` | `?host=&path=` |
| GET | `/files/read` | `?host=&path=&offset=&limit=`（offset 为 1 基起始行号） |
| POST | `/files/write` | `{host,path,text}` |
| GET | `/files/raw` | 流式读文件，图片预览与下载共用；`&download=1` 触发附件下载 |
| POST | `/files/upload` | **原始 body 即文件内容**，`?host=&path=&overwrite=`（面板用 XHR 拿上传进度） |
| POST | `/files/mkdir` `/files/remove` `/files/rename` | 目录与文件操作 |
| GET | `/asset/xterm.js` `/asset/xterm.css` `/asset/addon-fit.js` | 插件自带终端资源（客户端动态注入，加载失败降级为日志+输入框） |

## 6. 安全设计

- **明文密钥不出凭据服务**：主机清单只有元数据；面板与工具的任何响应都不回显密码，只给 `passwordConfigured`。
- **路由栅栏**：所有路由只接受回环地址或 `trustedAddresses` 白名单内的来源 + 匹配的 `Host` + 非 `cross-site` 请求，且来源 host 必须与本机一致（`lib/http.js` 的 `guardRoute`）；`trustedAddresses` 为空时行为与旧版一致（仅回环）；请求体有字节上限。
- **写操作显式确认**：`ssh_write_file` 需 `confirm:true`；`ssh_file_op remove` 需 `confirm:true`，删目录还要 `recursive:true`。
- **清单文件**：原子写（临时文件 + rename），POSIX 下 `600`；文件损坏时备份成 `hosts.json.corrupt-<ts>.json` 并重建，绝不让插件因为一个坏文件起不来。
- **资源回收**：插件卸载/停用时统一 `dispose()` 关闭所有会话、SFTP 流与连接；SSE 断开只取消订阅，不杀远端 shell。

## 7. 配置（`cordis.patch.yml`）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `hostsFile` | `<DSH_HOME>/dsh-ssh-terminal/hosts.json` | 主机清单路径 |
| `maxSessions` | `8` | 同时打开的 PTY 会话上限（1–32） |
| `bufferBytes` | `262144` | 每会话保留的输出字节数（16KB–4MB） |
| `execTimeoutMs` | `60000` | `ssh_exec` 默认超时（1s–10min） |
| `idleMs` | `120000` | 空闲连接回收时间（0 = 不回收） |
| `maxPreviewBytes` | `262144` | 预览单次读取上限（4KB–4MB） |
| `trustedAddresses` | `[]` | 额外放行的来源地址 / IPv4 CIDR 列表（默认仅回环；支持精确 IPv4/IPv6 与 IPv4 CIDR，如 `100.64.0.0/10`） |

<!-- @AI-Begin Wc5t8 20261217 Claude Code -->
配置示例（通过 Tailscale / 局域网地址访问 DSH Web）：

```yaml
- insert:
    - id: ssh-terminal
      name: 'dsh-ssh-terminal'
      config:
        trustedAddresses:
          - '100.64.0.0/10'   # Tailscale CGNAT 网段
          - '192.168.1.50'    # 可选：单台局域网主机
```

非回环 `Host`（如 `100.73.254.60:3080`）仅在来源地址命中 `trustedAddresses` 时放行；回环来源搭配非回环 `Host` 仍拒绝；`sec-fetch-site: cross-site` 一律拒绝；`X-Forwarded-For` 从不采信。
<!-- @AI-End Wc5t8 20261217 Claude Code -->

## 8. 测试与验证

```bash
npm test          # 4 个自动化套件 + 面板 key 检查，全部离线、无需真实主机
npm run preview   # 起面板离线预览（mock API + 假 PTY），浏览器打开 http://127.0.0.1:47910/
```

| 套件 | 覆盖 |
| --- | --- |
| `test/session.test.mjs`（33） | 连接池单飞/引用计数/回收、`exec` 头尾截断与超时、PTY 会话环形缓冲、单调游标、订阅推送、UTF-8 边界、dispose |
| `test/sftp.test.mjs`（24） | 列目录排序、权限文本、`readText` 1 基行偏移/二进制检测/字节截断、临时文件+rename、递归删除、流式上传下载、通道关闭 |
| `test/host.test.mjs`（21） | 工具与路由注册数量、主机增删改查与凭据迁移、脱敏、路由栅栏（非回环 403/方法 405/坏 JSON 400）、`trustedAddresses` 白名单（IPv4/CIDR/映射地址/cross-site/非法规则/路由放行）、旧版导入、损坏清单重建 |
| `test/dsh-contract.test.mjs`（57） | 用**真实** `@deepseek-ai/dsh-tools` 的 `assertSupportedJsonSchema`/`validateJsonSchemaValue` 校验 14 个工具的参数与输出 schema 及 `render` 输出 |
| `test/panel/check-keys.mjs` | zh/en 语言键一致、占位符一致、源码 key 全覆盖、slots 注册与资源地址 |

需要真实主机的（默认不跑，需 `<DSH_HOME>/dsh-ssh.json` 或 `SSH_E2E_*` 环境变量）：

```bash
node test/manual/e2e-real-host.mjs     # 25 步全链路：主机路由 → 14 个工具 → SSE → 上传下载 → 清理
node test/manual/ssh-core-smoke.mjs    # 连接池 / exec / PTY 冒烟
node test/manual/sftp-smoke.mjs        # SFTP 读写与传输冒烟
```

已在本机 172.80.13.15（CentOS 7 / OpenSSH 7.4）跑通：25/25 通过，覆盖 `ssh_exec` 退出码透传、`ssh_read_file` 行窗口、上传后远端内容核对、下载回读、PTY `cd` 保持目录、SSE `hello`+`data` 推送、未确认删除被拒、递归清理。e2e 里每个工具的**真实返回值**都会用已安装的 `@deepseek-ai/dsh-tools` 校验器对着声明的 `output.schema` 校验一遍（等价于 AI 调用时 DSH 做的检查，能抓出返回值多带字段这类问题）。面板在真实 DSH web 实例里验证：连接真实主机出 `root@` 提示符、逐键输入 `hostname` 有回显、文件页签列出 `/tmp`。

## 9. 目录结构

```
dsh-ssh-terminal/
├── index.js             Host 半：14 个工具 + 22 条路由 + 生命周期
├── client.js            Client 半：侧栏面板（终端/文件/主机）
├── cordis.patch.yml     bundle patch（insert 一行挂载 + 默认配置）
├── icon.svg             侧栏图标
├── locale/zh.json|en.json
├── lib/
│   ├── ssh.js           ssh2 连接池、exec、probe
│   ├── session.js       PTY 会话管理（环形缓冲 + 游标 + 订阅）
│   ├── sftp.js          SFTP 文件服务（列表/预览/写入/传输/流）
│   ├── store.js         主机清单 + 凭据 + 旧版导入
│   ├── http.js          路由栅栏、JSON/SSE/静态资源helper
│   └── format.js        工具结果的中文文本渲染
├── vendor/xterm/        xterm.js / xterm.css / addon-fit.js
├── test/                自动化套件 + 面板预览 + 真机手动脚本
└── CONTRACT.md          各文件职责与接口契约（实现依据）
```

## 10. 已知限制

- 同一主机的多个 PTY 会话共享池里那条 ssh2 连接：连接掉线会同时影响该主机上所有会话（会话按 `closed` 处理，缓冲保留可读）。
- 每次 SFTP 单次操作新建一个 SFTP 通道（用完即关），高并发下不如通道复用；已用"操作结束一定关通道"避免 sshd `MaxSessions` 打满。
- `ssh_terminal_send` 的"等待安静"是启发式（400ms 无新输出即返回），交互式全屏程序（vi/top）请用面板终端。
- 会话输出只保留最近 `bufferBytes`（默认 256KB）；游标过旧时会返回 `dropped: true`。
- 真机建连偶尔抖动（实测有一次 10.5s，其余 0.5s），超时兜底会返回中文错误而不是挂住。
<!-- @AI-End rD4mZ 20261104 DSH -->

## 11. 插件版本区

面板页脚显示本插件（`dsh-ssh-terminal`）的本地版本、GitHub Release 最新版本与更新状态：

- 打开面板时请求 `GET /api/dsh-plugin-groups/versions/list`，按 `name === 'dsh-ssh-terminal'` 取本插件条目。
- 有新版本时显示「升级」按钮，确认后调用 `POST /api/dsh-plugin-groups/versions/upgrade`（请求体 `{ "name": "dsh-ssh-terminal" }`）；升级期间按钮禁用并显示「升级中…」，结束后展示结果与返回的 `message`。
- 版本检测、下载与安装均由 `dsh-plugin-groups` 插件提供的版本中心路由统一实现，本插件只负责展示与触发；未安装 `dsh-plugin-groups` 或路由不可用（404 / 请求异常）时，版本区降级显示「版本中心未启用」，不影响面板其它功能。
