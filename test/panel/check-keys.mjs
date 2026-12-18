/**
 * Static self-check for the `dsh-ssh-terminal` client half.
 *
 * Loads `client.js` in a fake `window`, runs `apply(ctx)` against stub services
 * and then verifies:
 *   1. `zh` and `en` expose exactly the same key set (and the same `{placeholder}`
 *      set per key);
 *   2. every literal `t('...')` key used in the source exists in both dictionaries,
 *      and the dynamic key families (`terminal.status.*`, `hosts.auth.*`) cover
 *      every value the panel can produce;
 *   3. the `main` panel and the `sidebar.panellist` row are registered under
 *      `ssh-terminal` with `order: 40`, and the panel root carries
 *      `data-dsh-panel="ssh-terminal"`;
 *   4. the xterm asset routes and the terminal/file routes the panel calls are the
 *      ones pinned by CONTRACT.md section 7;
 *   5. the plugin manifest locale files ship a name/description pair.
 *
 * Usage: node test/panel/check-keys.mjs
 */
// @AI-Begin nK3vT 20261104 DSH
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..', '..');
const CLIENT_FILE = path.join(PLUGIN_ROOT, 'client.js');
const NS = 'dsh-ssh-terminal';
const PANEL_ID = 'ssh-terminal';

/** Extract the `{name}` placeholder set of one template. */
function placeholdersOf(template) {
  const found = new Set();
  const pattern = /\{(\w+)\}/g;
  let match = pattern.exec(template);
  while (match !== null) {
    found.add(match[1]);
    match = pattern.exec(template);
  }
  return found;
}

/** Compare two sets and describe the difference. */
function diffSets(left, right) {
  return {
    onlyLeft: [...left].filter((item) => !right.has(item)),
    onlyRight: [...right].filter((item) => !left.has(item)),
  };
}
// @AI-End nK3vT 20261104 DSH

// @AI-Begin pQ6wB 20261104 DSH
/** Load the plugin through a fake module loader and return its dictionaries/slots. */
async function bootPlugin() {
  const source = await readFile(CLIENT_FILE, 'utf8');
  /** Definitions handed to `window.__ModuleLoader__.load`. */
  const definitions = [];
  const fakeWindow = {
    __ModuleLoader__: {
      load(definition) {
        definitions.push(definition);
      },
    },
  };
  // The plugin bundle is a classic script: only `window` is a free variable.
  // eslint-disable-next-line no-new-func
  new Function('window', source)(fakeWindow);
  if (definitions.length !== 1) throw new Error(`期望正好一次 __ModuleLoader__.load，实际 ${definitions.length} 次`);

  const dictionaries = {};
  const slotEntries = [];
  const ctx = {
    effect(setup) {
      const dispose = typeof setup === 'function' ? setup() : undefined;
      return typeof dispose === 'function' ? dispose : () => {};
    },
    get: () => undefined,
    layout: { selectPanel: () => {} },
    locale: {
      register(namespace, pair) {
        dictionaries[namespace] = pair;
        return () => {};
      },
      bind: (namespace) => (key) => (dictionaries[namespace]?.zh ?? {})[key] ?? key,
    },
    slots: {
      inject: (name, register) => register(),
      register(definition, Component) {
        slotEntries.push({ definition, Component });
        return definition;
      },
    },
  };

  const plugin = definitions[0].factory((name) => {
    if (name !== 'react') throw new Error(`未预期的依赖：${name}`);
    return { createElement: () => null, Fragment: {} };
  });
  if (!Array.isArray(plugin.inject)) throw new Error('插件没有声明 inject');
  if (typeof plugin.apply !== 'function') throw new Error('插件没有导出 apply');
  plugin.apply(ctx);
  return { id: definitions[0].id, inject: plugin.inject, dictionaries, slotEntries, source };
}
// @AI-End pQ6wB 20261104 DSH

// @AI-Begin rS8xD 20261104 DSH
/** Read and parse one manifest locale file. */
async function readLocaleFile(name) {
  const file = path.join(PLUGIN_ROOT, 'locale', name);
  const text = await readFile(file, 'utf8');
  return { file, data: JSON.parse(text) };
}
// @AI-End rS8xD 20261104 DSH

// @AI-Begin sT9yF 20261104 DSH
/** Run every check and collect failures. */
async function main() {
  const failures = [];
  const { id, inject, dictionaries, slotEntries, source } = await bootPlugin();

  if (id !== NS) failures.push(`__ModuleLoader__.load id 期望 ${NS}，实际 ${id}`);
  if (inject.join(',') !== 'slots,locale,layout') {
    failures.push(`inject 期望 ['slots','locale','layout']，实际 ${JSON.stringify(inject)}`);
  }

  const pair = dictionaries[NS];
  if (pair === undefined) {
    failures.push(`未注册 NS=${NS} 的字典`);
  } else {
    const zhKeys = new Set(Object.keys(pair.zh ?? {}));
    const enKeys = new Set(Object.keys(pair.en ?? {}));
    const keyDiff = diffSets(zhKeys, enKeys);
    for (const key of keyDiff.onlyLeft) failures.push(`zh 有但 en 缺少的 key：${key}`);
    for (const key of keyDiff.onlyRight) failures.push(`en 有但 zh 缺少的 key：${key}`);
    for (const key of zhKeys) {
      if (!enKeys.has(key)) continue;
      if (String(pair.zh[key]).trim() === '') failures.push(`key ${key} 的 zh 文案为空`);
      if (String(pair.en[key]).trim() === '') failures.push(`key ${key} 的 en 文案为空`);
      const placeholderDiff = diffSets(placeholdersOf(String(pair.zh[key])), placeholdersOf(String(pair.en[key])));
      for (const name of placeholderDiff.onlyLeft) failures.push(`key ${key} 的占位符 {${name}} 只在 zh 中存在`);
      for (const name of placeholderDiff.onlyRight) failures.push(`key ${key} 的占位符 {${name}} 只在 en 中存在`);
    }

    // Every literal t('key') in the source must exist; keys ending with '.' are
    // dynamic families resolved below.
    const literalPattern = /(?<![\w$.])t\(\s*'([a-zA-Z][\w.]*)'/g;
    const literals = new Set();
    let match = literalPattern.exec(source);
    while (match !== null) {
      literals.add(match[1]);
      match = literalPattern.exec(source);
    }
    const families = {
      'terminal.status.': ['idle', 'connecting', 'connected', 'exited', 'error'],
      'hosts.auth.': ['password', 'key', 'agent'],
    };
    for (const key of literals) {
      if (key.endsWith('.')) {
        const suffixes = families[key];
        if (suffixes === undefined) {
          failures.push(`动态 key 前缀没有在 check-keys 中登记：${key}`);
          continue;
        }
        for (const suffix of suffixes) {
          if (!zhKeys.has(`${key}${suffix}`)) failures.push(`动态 key 缺失（zh）：${key}${suffix}`);
          if (!enKeys.has(`${key}${suffix}`)) failures.push(`动态 key 缺失（en）：${key}${suffix}`);
        }
        continue;
      }
      if (!zhKeys.has(key)) failures.push(`源码使用的 key 不在字典中：${key}`);
    }
  }

  const sidebar = slotEntries.find((entry) => entry.definition.name === 'sidebar.panellist');
  const main = slotEntries.find((entry) => entry.definition.name === 'main');
  if (sidebar === undefined) {
    failures.push('未注册 sidebar.panellist');
  } else {
    if (sidebar.definition.id !== PANEL_ID) failures.push(`侧栏 id 期望 ${PANEL_ID}，实际 ${sidebar.definition.id}`);
    if (sidebar.definition.order !== 40) failures.push(`侧栏 order 期望 40，实际 ${sidebar.definition.order}`);
    if (sidebar.definition.locale !== NS) failures.push('侧栏入口未绑定 locale 命名空间');
    if (typeof sidebar.Component !== 'function') failures.push('侧栏入口没有渲染组件');
    if (typeof sidebar.definition.label !== 'function') {
      failures.push('侧栏入口的 label 不是函数');
    } else {
      const label = sidebar.definition.label();
      if (label !== pair?.zh?.['panel.label']) failures.push(`侧栏 label 期望「${pair?.zh?.['panel.label']}」，实际「${label}」`);
    }
  }
  if (main === undefined) {
    failures.push('未注册 main 面板');
  } else {
    if (main.definition.key !== PANEL_ID) failures.push(`main key 期望 ${PANEL_ID}，实际 ${main.definition.key}`);
    if (main.definition.locale !== NS) failures.push('main 面板未绑定 locale 命名空间');
    if (typeof main.Component !== 'function') failures.push('main 面板没有渲染组件');
  }
  // @AI-End sT9yF 20261104 DSH

  // @AI-Begin uV2zH 20261104 DSH
  // Static markers the shell and CONTRACT.md section 7/8 rely on.
  const requiredSnippets = [
    ["'data-dsh-panel': PANEL_ID", '面板根节点没有 data-dsh-panel=PANEL_ID'],
    ['/api/dsh-ssh-terminal', '路由前缀不是 /api/dsh-ssh-terminal'],
    ['/asset/xterm.js', '缺少 xterm.js 资源地址'],
    ['/asset/xterm.css', '缺少 xterm.css 资源地址'],
    ['/asset/addon-fit.js', '缺少 addon-fit.js 资源地址'],
    ['/terminal/stream', '缺少 SSE /terminal/stream'],
    ['/terminal/input', '缺少 POST /terminal/input'],
    ['/terminal/resize', '缺少 POST /terminal/resize'],
    ['/terminal/close', '缺少 POST /terminal/close'],
    ['/files/list', '缺少 GET /files/list'],
    ['/files/read', '缺少 GET /files/read'],
    ['/files/write', '缺少 POST /files/write'],
    ['/files/raw', '缺少 GET /files/raw'],
    ['/files/upload', '缺少 POST /files/upload'],
    ['/files/mkdir', '缺少 POST /files/mkdir'],
    ['/files/remove', '缺少 POST /files/remove'],
    ['/files/rename', '缺少 POST /files/rename'],
    ['/hosts/save', '缺少 POST /hosts/save'],
    ['/hosts/delete', '缺少 POST /hosts/delete'],
    ['/hosts/test', '缺少 POST /hosts/test'],
    ['new window.Terminal(', '没有用 window.Terminal 建终端'],
    ['new window.FitAddon.FitAddon()', '没有用 window.FitAddon.FitAddon()'],
    ['new window.EventSource(', '没有用 EventSource 接终端流'],
    ['data-dsh-plugin-css', '样式没有 data-dsh-plugin-css 标记'],
    ["'data-dsh-tab':", '缺少终端页签标记 data-dsh-tab'],
  ];
  for (const [snippet, message] of requiredSnippets) {
    if (!source.includes(snippet)) failures.push(`${message}（缺少 ${snippet}）`);
  }
  if (source.includes('console.log(')) failures.push('client.js 中残留 console.log');
  if (/console\.(warn|error)\(/.test(source)) failures.push('client.js 中残留 console.warn/console.error');

  // Manifest locale files: DSH reads `meta.title`/`meta.description`; the contract
  // also asks for a top-level name/description pair, so both must be present.
  for (const name of ['zh.json', 'en.json']) {
    let parsed;
    try {
      parsed = await readLocaleFile(name);
    } catch (error) {
      failures.push(`locale/${name} 读取失败：${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const data = parsed.data ?? {};
    if (typeof data.name !== 'string' || data.name.trim() === '') failures.push(`locale/${name} 缺少 name`);
    if (typeof data.description !== 'string' || data.description.trim() === '') failures.push(`locale/${name} 缺少 description`);
    if (data.meta === undefined || typeof data.meta.title !== 'string' || data.meta.title.trim() === '') {
      failures.push(`locale/${name} 缺少 meta.title`);
    }
    if (data.meta === undefined || typeof data.meta.description !== 'string' || data.meta.description.trim() === '') {
      failures.push(`locale/${name} 缺少 meta.description`);
    }
  }

  if (failures.length > 0) {
    console.error(`[check-keys] 未通过（${failures.length} 项）：`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log('[check-keys] 通过：zh/en 键集一致、占位符一致、源码 key 全覆盖、动态 key 完整、slots 注册与资源地址正确。');
  console.log(`[check-keys] zh keys=${Object.keys(pair.zh).length}，en keys=${Object.keys(pair.en).length}，静态断言=${requiredSnippets.length} 项`);
}
// @AI-End uV2zH 20261104 DSH

main().catch((error) => {
  console.error(`[check-keys] 执行失败：${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
