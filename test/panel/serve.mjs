/**
 * Zero-dependency static server for the `dsh-ssh-terminal` panel preview.
 *
 * Serves the harness page, the plugin's real `client.js`, the vendored xterm
 * assets and every `/api/dsh-ssh-terminal/**` route from `mock-api.js`, so the
 * panel renders and behaves offline (no DSH, no SSH, no CDN).
 *
 * React is not vendored as a UMD build here (React 19 ships CommonJS only), so
 * this server locates an existing React install on the machine, serves its CJS
 * files under `/npm/**`, and the page runs them through a ~60-line CommonJS
 * loader shim. Use `--react-dir <node_modules>` when the automatic search misses.
 *
 * Usage:
 *   node test/panel/serve.mjs
 *   node test/panel/serve.mjs --port 47910
 *   node test/panel/serve.mjs --react-dir D:\\path\\to\\node_modules
 *
 * Environment overrides: DSH_SSH_PANEL_PORT, DSH_SSH_PANEL_REACT_DIR.
 */
// @AI-Begin gG7zN 20261104 DSH
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createMockState, handleApi } from './mock-api.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..', '..');
const HOST = '127.0.0.1';
const BASE = '/api/dsh-ssh-terminal';

/** MIME table for the handful of extensions the harness serves. */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

/** Read `--flag value` from argv, falling back to an environment variable. */
function cliOption(flag, envName, fallback) {
  const index = process.argv.indexOf(flag);
  if (index >= 0 && index + 1 < process.argv.length) return process.argv[index + 1];
  const fromEnv = process.env[envName];
  return typeof fromEnv === 'string' && fromEnv !== '' ? fromEnv : fallback;
}
// @AI-End gG7zN 20261104 DSH

// @AI-Begin hH8aP 20261104 DSH
/** Whether one path exists (never throws for odd drives/ACLs). */
function exists(target) {
  try {
    return existsSync(target);
  } catch {
    return false;
  }
}

/** The CJS files the browser shim needs, relative to a `node_modules` root. */
const REACT_FILES = [
  'react/index.js',
  'react/cjs/react.development.js',
  'react-dom/index.js',
  'react-dom/cjs/react-dom.development.js',
  'react-dom/client.js',
  'react-dom/cjs/react-dom-client.development.js',
  'scheduler/index.js',
  'scheduler/cjs/scheduler.development.js',
];

/** Whether one `node_modules` root carries the React 18/19 CJS builds we serve. */
function hasReactBuilds(root) {
  return REACT_FILES.every((file) => exists(path.join(root, file)));
}

/**
 * Locate an existing React install (React 18 or 19 CommonJS build).
 * @returns `{root, source}` or null when nothing could be found.
 */
function resolveReactRoot() {
  const explicit = cliOption('--react-dir', 'DSH_SSH_PANEL_REACT_DIR', '');
  if (explicit !== '') {
    try {
      return { root: path.resolve(explicit), source: `--react-dir ${explicit}` };
    } catch {
      return null;
    }
  }
  const candidates = [
    path.join(PLUGIN_ROOT, 'node_modules'),
    path.join(HERE, 'node_modules'),
    path.join(os.homedir(), '.dsh', 'profiles', 'node_modules'),
    path.join(os.homedir(), '.dsh', 'profiles', 'web', 'node_modules'),
    path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules'),
    path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules'),
    path.join(process.cwd(), 'node_modules'),
    'D:\\ai-product\\personal-workspace-web\\frontend\\node_modules',
    'D:\\ai-product\\deepseek-harness\\node_modules',
    'D:\\ai-product\\deepseek-harness\\apps\\web\\node_modules',
  ].filter((root) => root !== '');
  for (const root of candidates) {
    if (hasReactBuilds(root)) return { root, source: root };
  }
  return null;
}
// @AI-End hH8aP 20261104 DSH

// @AI-Begin iJ9bQ 20261104 DSH
/** Send one text/JSON-ish error body. */
function sendText(response, status, text, contentType) {
  const body = Buffer.from(String(text), 'utf8');
  response.writeHead(status, {
    'content-type': contentType ?? 'text/plain; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}

/** Stream one file with a MIME type and a no-store cache header. */
async function sendFile(response, filePath, contentType) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    sendText(response, 404, `未找到：${path.basename(filePath)}`);
    return;
  }
  if (info.isFile() !== true) {
    sendText(response, 404, `不是文件：${path.basename(filePath)}`);
    return;
  }
  const body = await readFile(filePath);
  response.writeHead(200, {
    'content-type': contentType ?? MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}
// @AI-End iJ9bQ 20261104 DSH

// @AI-Begin jK2cR 20261104 DSH
/** Theme tokens + harness shell styles (light/dark), mirroring the DSH Web frame. */
const HARNESS_CSS = `
:root {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-bg-layer-1: #f7f8fa;
  --dsw-alias-bg-layer-2: #eceef3;
  --dsw-alias-bg-overlay: #ffffff;
  --dsw-alias-label-primary: #1b1d21;
  --dsw-alias-label-secondary: #6b7280;
  --dsw-alias-border-l1: #d8dbe2;
  --dsw-alias-brand-primary: #2f6fed;
  --dsw-alias-state-success-primary: #1f9254;
  --dsw-alias-state-warn-primary: #a86400;
  --dsw-alias-state-error-primary: #c62828;
}
[data-theme="dark"] {
  --dsw-alias-bg-base: #16181d;
  --dsw-alias-bg-layer-1: #1e2128;
  --dsw-alias-bg-layer-2: #282c35;
  --dsw-alias-bg-overlay: #1e2128;
  --dsw-alias-label-primary: #e8eaee;
  --dsw-alias-label-secondary: #9aa1ad;
  --dsw-alias-border-l1: #343945;
  --dsw-alias-brand-primary: #6f9bff;
  --dsw-alias-state-success-primary: #4cc17e;
  --dsw-alias-state-warn-primary: #e0a33a;
  --dsw-alias-state-error-primary: #ef6b6b;
}
html, body { height: 100%; margin: 0; }
body {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
}
.harness-frame { height: 100%; min-height: 0; display: flex; flex-direction: column; }
.harness-bar {
  flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
  padding: 6px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1); font-size: 12px; color: var(--dsw-alias-label-secondary);
}
.harness-bar strong { color: var(--dsw-alias-label-primary); font-weight: 600; }
.harness-bar button {
  height: 24px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 12px; cursor: pointer;
}
.harness-bar button[aria-pressed="true"] { border-color: transparent; background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); }
.harness-shell { flex: 1 1 auto; min-height: 0; display: flex; }
.harness-sidebar {
  flex: 0 0 196px; min-height: 0; display: flex; flex-direction: column; gap: 4px;
  padding: 12px 8px; border-right: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
}
.harness-sidebarLabel { padding: 0 8px 6px; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
.harness-entry {
  display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 8px;
  border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; text-align: left; cursor: pointer;
}
.harness-entry:hover { background: var(--dsw-alias-bg-layer-2); }
.harness-entry[aria-pressed="true"] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
.harness-main { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--dsw-alias-bg-base); }
.harness-main > * { flex: 1 1 auto; min-height: 0; }
.harness-missing { margin: 24px; padding: 16px; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 10px; color: var(--dsw-alias-state-error-primary); font-size: 13px; }
.harness-status { margin-left: auto; font-size: 11.5px; }
`;

/**
 * The inline React boot script: a CommonJS loader shim for the React 19 files
 * served under `/npm/**`, then the fake shell (slots + locale + ctx) that boots
 * `client.js` exactly like DSH does.
 */
const BOOT_SCRIPT = `
(function () {
  'use strict';
  var NS = 'dsh-ssh-terminal';
  var FILES = [
    'react/index.js',
    'react/cjs/react.development.js',
    'react-dom/index.js',
    'react-dom/cjs/react-dom.development.js',
    'react-dom/client.js',
    'react-dom/cjs/react-dom-client.development.js',
    'scheduler/index.js',
    'scheduler/cjs/scheduler.development.js'
  ];
  var ENTRY = {
    'react': 'react/index.js',
    'react-dom': 'react-dom/index.js',
    'react-dom/client': 'react-dom/client.js',
    'scheduler': 'scheduler/index.js'
  };
  var processShim = { env: { NODE_ENV: 'development' } };
  var sources = {};
  var cache = {};

  function normalize(target) {
    var parts = [];
    target.split('/').forEach(function (part) {
      if (part === '' || part === '.') return;
      if (part === '..') { parts.pop(); return; }
      parts.push(part);
    });
    return parts.join('/');
  }

  function resolveId(fromId, request) {
    if (ENTRY[request] !== undefined) return ENTRY[request];
    if (request.charAt(0) === '.') {
      var cut = fromId.lastIndexOf('/');
      return normalize(fromId.slice(0, cut + 1) + request);
    }
    throw new Error('无法解析模块 ' + request + '（来自 ' + fromId + '）');
  }

  function loadModule(id) {
    if (cache[id] !== undefined) return cache[id].exports;
    var module = { exports: {} };
    cache[id] = module;
    if (sources[id] === undefined) throw new Error('模块未预取：' + id);
    var factory = new Function('module', 'exports', 'require', 'process', sources[id] + '\\n//# sourceURL=/npm/' + id);
    factory(module, module.exports, function (request) {
      return loadModule(resolveId(id, request));
    }, processShim);
    return module.exports;
  }

  function fetchModules() {
    return Promise.all(FILES.map(function (file) {
      return fetch('/npm/' + file).then(function (response) {
        if (response.ok !== true) throw new Error('读取 ' + file + ' 失败（HTTP ' + response.status + '）');
        return response.text().then(function (text) { sources[file] = text; });
      });
    }));
  }

  function fillTemplate(template, params) {
    if (params === undefined || params === null) return String(template);
    return String(template).replace(/\\{(\\w+)\\}/g, function (match, key) {
      return params[key] === undefined ? match : String(params[key]);
    });
  }

  function boot(React, ReactDOMClient) {
    var h = React.createElement;
    var registry = { main: {}, 'sidebar.panellist': {} };
    var dictionaries = {};
    var localeState = { locale: 'zh' };

    function lookup(namespace, localeName, key) {
      var pair = dictionaries[namespace] || { zh: {}, en: {} };
      var dictionary = pair[localeName] || pair.zh || {};
      return dictionary[key] === undefined ? key : dictionary[key];
    }

    var slots = {
      inject: function (name, register) { if (typeof register === 'function') register(); },
      register: function (definition, Component) {
        var source = definition !== null && typeof definition === 'object' ? definition : {};
        var name = source.name || '';
        var key = source.key !== undefined ? source.key : (source.id !== undefined ? source.id : '');
        if (registry[name] === undefined) registry[name] = {};
        registry[name][key] = { definition: source, Component: Component };
        return source;
      }
    };
    var locale = {
      register: function (namespace, pair) { dictionaries[namespace] = pair; return function () {}; },
      bind: function (namespace) {
        return function (key, params) { return fillTemplate(lookup(namespace, localeState.locale, key), params); };
      }
    };
    var ctx = {
      effect: function (setup) {
        var dispose = typeof setup === 'function' ? setup() : setup;
        return typeof dispose === 'function' ? dispose : function () {};
      },
      get: function () { return undefined; },
      layout: { selectPanel: function () {} },
      slots: slots,
      locale: locale
    };

    function bootPlugins() {
      var definitions = Array.isArray(window.__dshPluginDefs) ? window.__dshPluginDefs : [];
      var booted = [];
      definitions.forEach(function (definition) {
        var plugin = definition.factory(function (name) { return name === 'react' ? React : undefined; });
        if (plugin !== null && typeof plugin === 'object' && typeof plugin.apply === 'function') {
          plugin.apply(ctx);
          booted.push(definition.id);
        }
      });
      return booted;
    }

    function Harness() {
      var localeHook = React.useState(localeState.locale);
      var localeName = localeHook[0];
      var setLocaleName = localeHook[1];
      localeState.locale = localeName;
      var sidebar = registry['sidebar.panellist'];
      var keys = Object.keys(sidebar);
      keys.sort(function (left, right) {
        var a = sidebar[left].definition.order === undefined ? 100 : sidebar[left].definition.order;
        var b = sidebar[right].definition.order === undefined ? 100 : sidebar[right].definition.order;
        return a - b;
      });
      var firstMain = Object.keys(registry.main)[0];
      var activeHook = React.useState(firstMain === undefined ? '' : firstMain);
      var activeMain = activeHook[0];
      var setActiveMain = activeHook[1];
      var t = function (key, params) { return fillTemplate(lookup(NS, localeName, key), params); };
      var mainEntry = registry.main[activeMain];
      window.__dshHarness = {
        setLocale: function (next) { setLocaleName(next === 'en' ? 'en' : 'zh'); },
        setPanel: function (next) { setActiveMain(next); },
        getActivePanel: function () { return activeMain; },
        dictionaries: dictionaries,
        registry: registry
      };
      return h('div', { className: 'harness-frame' },
        h('div', { className: 'harness-bar' },
          h('span', null, h('strong', null, '面板独立预览')),
          h('span', null, '离线 mock：终端 / 文件 / 主机全部来自 test/panel/mock-api.js'),
          h('span', { className: 'harness-status', id: 'harness-status' }, '正在加载…')),
        h('div', { className: 'harness-shell' },
          h('nav', { className: 'harness-sidebar', 'aria-label': '侧栏面板' },
            h('div', { className: 'harness-sidebarLabel' }, '面板'),
            keys.map(function (key) {
              var item = sidebar[key];
              var id = item.definition.id || key;
              var Icon = item.Component;
              var label = typeof item.definition.label === 'function' ? item.definition.label() : id;
              return h('button', {
                key: key,
                type: 'button',
                className: 'harness-entry',
                'data-dsh-entry': id,
                'aria-pressed': activeMain === id,
                onClick: function () { setActiveMain(id); }
              }, Icon === undefined ? null : h(Icon, { size: 16 }), h('span', null, label));
            })),
          h('main', { className: 'harness-main', 'data-dsh-main': '' },
            mainEntry === undefined
              ? h('div', { className: 'harness-missing' }, '没有注册 main 面板（检查 client.js 的 slots.inject）')
              : h(mainEntry.Component, { t: t, locale: localeName }))));
    }

    var booted = bootPlugins();
    ReactDOMClient.createRoot(document.getElementById('app')).render(h(Harness));
    window.__dshHarnessBooted = booted;
    var status = document.getElementById('harness-status');
    if (status !== null) status.textContent = '插件已挂载：' + (booted.join(', ') || '(无)');
  }

  function main() {
    fetchModules().then(function () {
      var React = loadModule('react/index.js');
      var ReactDOMClient = loadModule('react-dom/client.js');
      boot(React, ReactDOMClient);
    }).catch(function (error) {
      document.getElementById('app').textContent = 'React 加载失败：' + (error && error.message ? error.message : String(error));
      window.__dshHarnessError = String(error && error.message ? error.message : error);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
  else main();
})();
`;

/** Build the harness page HTML (single file, no external CDN). */
function renderHtml() {
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<link rel="icon" href="data:," />',
    '<title>dsh-ssh-terminal · 面板独立预览</title>',
    '<style>' + HARNESS_CSS + '</style>',
    '</head>',
    '<body>',
    '<div id="app"></div>',
    '<script>',
    'window.__dshPluginDefs = [];',
    'window.__ModuleLoader__ = { load: function (definition) { window.__dshPluginDefs.push(definition); } };',
    '</script>',
    '<script src="/client.js"></script>',
    '<script>' + BOOT_SCRIPT + '</script>',
    '<script>',
    'window.__dshHarnessTools = {',
    '  setLocale: function (next) { if (window.__dshHarness) window.__dshHarness.setLocale(next); },',
    '  setTheme: function (next) { document.documentElement.dataset.theme = next; }',
    '};',
    '</script>',
    '</body>',
    '</html>',
  ].join('\n');
}
// @AI-End jK2cR 20261104 DSH

// @AI-Begin kL3dS 20261104 DSH
/**
 * Route one request: harness page, plugin client, React CJS files, vendored
 * xterm assets and the mocked Host API.
 * @param request - Node request.
 * @param response - Node response.
 * @param reactRoot - resolved `node_modules` root carrying React.
 * @param state - mock state.
 */
async function handleRequest(request, response, reactRoot, state) {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? HOST}`);
  const pathname = decodeURIComponent(url.pathname);

  if (request.method === 'GET' && pathname === '/') {
    sendText(response, 200, renderHtml(), 'text/html; charset=utf-8');
    return;
  }
  if (request.method === 'GET' && pathname === '/client.js') {
    await sendFile(response, path.join(PLUGIN_ROOT, 'client.js'), 'text/javascript; charset=utf-8');
    return;
  }
  if (pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  // React CommonJS files: only the three packages the shim needs, never anything
  // outside the resolved install.
  if (request.method === 'GET' && pathname.startsWith('/npm/')) {
    const relative = pathname.slice('/npm/'.length);
    const allowed = REACT_FILES.includes(relative)
      || /^(react|react-dom|scheduler)\/cjs\/[A-Za-z0-9._-]+\.js$/.test(relative);
    if (allowed !== true) {
      sendText(response, 403, '只允许读取 React 的 CJS 构建文件');
      return;
    }
    const target = path.resolve(reactRoot, relative);
    if (target.startsWith(path.resolve(reactRoot) + path.sep) !== true) {
      sendText(response, 403, '路径越界');
      return;
    }
    await sendFile(response, target, 'text/javascript; charset=utf-8');
    return;
  }
  // Vendored xterm assets, exactly under the contract's asset route.
  if (request.method === 'GET' && pathname.startsWith(`${BASE}/asset/`)) {
    const name = pathname.slice(`${BASE}/asset/`.length);
    if (['xterm.js', 'xterm.css', 'addon-fit.js'].includes(name) !== true) {
      sendText(response, 404, `未知资源：${name}`);
      return;
    }
    await sendFile(response, path.join(PLUGIN_ROOT, 'vendor', 'xterm', name));
    return;
  }
  if (pathname.startsWith('/api/')) {
    await handleApi(request, response, url, state);
    return;
  }
  sendText(response, 404, `未找到：${request.method} ${pathname}`);
}
// @AI-End kL3dS 20261104 DSH

// @AI-Begin mL4eT 20261104 DSH
/** Listen on one port, retrying the next port when it is taken. */
function listen(server, startPort) {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const tryPort = (port) => {
      const onError = (error) => {
        server.removeListener('listening', onListening);
        if (error.code === 'EADDRINUSE' && attempt < 20) {
          attempt += 1;
          tryPort(port + 1);
          return;
        }
        reject(error);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve(port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, HOST);
    };
    tryPort(startPort);
  });
}

/** Boot the preview server. */
async function main() {
  const react = resolveReactRoot();
  if (react === null) {
    console.error('[panel] 找不到 React 的 CommonJS 构建（react/react-dom/scheduler）。');
    console.error('[panel] 请用 --react-dir <node_modules 目录> 指向一个装了 React 18/19 的目录。');
    process.exitCode = 1;
    return;
  }
  const state = createMockState();
  const server = createServer((request, response) => {
    handleRequest(request, response, react.root, state).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (response.headersSent === true) {
        response.end();
        return;
      }
      sendText(response, 500, `[panel] 内部错误：${message}`);
    });
  });
  const startPort = Number(cliOption('--port', 'DSH_SSH_PANEL_PORT', '47910'));
  const port = await listen(server, Number.isFinite(startPort) ? startPort : 47910);
  const url = `http://${HOST}:${port}/`;
  console.log('[panel] dsh-ssh-terminal 面板预览已启动');
  console.log(`[panel] 页面：${url}`);
  console.log(`[panel] client.js：${path.join(PLUGIN_ROOT, 'client.js')}`);
  console.log(`[panel] React CJS：${react.root}（来源：${react.source}）`);
  console.log('[panel] 终端为假 PTY：输入 ls / pwd / whoami / uptime 有对应输出');
  console.log('[panel] Ctrl+C 停止');

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(`[panel] 启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
// @AI-End mL4eT 20261104 DSH
