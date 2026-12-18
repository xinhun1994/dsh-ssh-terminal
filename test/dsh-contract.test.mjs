// @AI-Begin yT5vJ 20261104 DSH
/**
 * Contract test against the real `@deepseek-ai/dsh-tools` runtime.
 *
 * `host.test.mjs` proves the plugin's behavior with a mock registry. This test
 * proves the *definitions* are acceptable to the runtime that will really load
 * them: every parameter schema must be an object-root schema inside the enforced
 * JSON-Schema subset, every output schema must pass the registry's own
 * `assertSupportedJsonSchema`, and every `render` must return model content for a
 * schema-shaped sample value.
 *
 * The validators are imported from the installed DSH profile (not from this
 * plugin), because that is the exact code that runs in production. When no
 * profile is found the test reports SKIP and exits 0.
 *
 * Run: node test/dsh-contract.test.mjs
 */

import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';
// @AI-End yT5vJ 20261104 DSH

// @AI-Begin pL8cN 20261104 DSH
let passed = 0;
const failures = [];

/**
 * Record one assertion.
 * @param name - test name.
 * @param task - assertion body.
 */
async function test(name, task) {
  try {
    await task();
    passed += 1;
    console.log('PASS ' + name);
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.message : String(error) });
    console.log('FAIL ' + name + ' — ' + (error instanceof Error ? error.message : String(error)));
  }
}

/**
 * Locate the installed DSH tool-registry validators.
 * @returns the module namespace, or null when this machine has no profile.
 */
async function loadDshTools() {
  const candidates = [];
  if (typeof process.env.DSH_TOOLS_LIB === 'string' && process.env.DSH_TOOLS_LIB !== '') {
    candidates.push(process.env.DSH_TOOLS_LIB);
  }
  candidates.push(path.join(os.homedir(), '.dsh', 'profiles', 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js'));
  candidates.push(path.join(os.homedir(), '.dsh', 'profiles', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js'));
  for (const candidate of candidates) {
    try {
      return await import(pathToFileURL(candidate).href);
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

/**
 * Build one sample value for a JSON-Schema node in the enforced subset.
 * @param node - schema node.
 * @returns a value that validates against it.
 */
function sampleFor(node) {
  if (node === null || typeof node !== 'object') return null;
  if (Array.isArray(node.oneOf) && node.oneOf.length > 0) return sampleFor(node.oneOf[0]);
  if (typeof node.const === 'string' || typeof node.const === 'number' || typeof node.const === 'boolean') return node.const;
  if (Array.isArray(node.enum) && node.enum.length > 0) return node.enum[0];
  switch (node.type) {
    case 'object': {
      const value = {};
      for (const key of node.required ?? []) {
        value[key] = sampleFor(node.properties?.[key] ?? {});
      }
      return value;
    }
    case 'array':
      return node.items === undefined ? [] : [sampleFor(node.items)];
    case 'string':
      return 'x';
    case 'integer':
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'null':
      return null;
    default:
      return null;
  }
}

/**
 * Build one mock Host context good enough for `apply`.
 * @returns the recorded registrations.
 */
function createMockContext() {
  const tools = new Map();
  const secrets = new Map();
  const credentials = {
    async resolve(ref) {
      return secrets.has(ref) ? { value: secrets.get(ref), source: 'stored' } : undefined;
    },
    async set(ref, value) {
      secrets.set(ref, value);
    },
    async unset(ref) {
      secrets.delete(ref);
    },
  };
  const ctx = {
    logger: null,
    get: (name) => (name === 'credentials' ? credentials : undefined),
    tools: { register: (definition) => tools.set(definition.name, definition) },
    webServer: { register: () => () => {} },
    effect: (setup) => {
      setup();
    },
  };
  return { ctx, tools, secrets };
}
// @AI-End pL8cN 20261104 DSH

// @AI-Begin rG4wQ 20261104 DSH
const dshTools = await loadDshTools();
if (dshTools === null) {
  console.log('SKIP 未找到已安装的 @deepseek-ai/dsh-tools（可用 DSH_TOOLS_LIB 指定其 lib/index.js）');
  process.exit(0);
}

const root = await mkdtemp(join(tmpdir(), 'dsh-ssh-terminal-contract-'));
await mkdir(root, { recursive: true });
process.env.DSH_HOME = root;

try {
  const { ctx, tools } = createMockContext();
  apply({ ...ctx, logger: null }, { hostsFile: join(root, 'hosts.json') });

  await test('工具数量为 14', async () => {
    if (tools.size !== 14) throw new Error('工具数量应为 14，实际 ' + tools.size);
  });

  for (const [toolName, definition] of tools) {
    await test(toolName + '：参数 schema 落在受支持子集内且为 object 根', async () => {
      dshTools.assertSupportedJsonSchema(definition.parameters);
      if (definition.parameters.type !== 'object') throw new Error('parameters 必须是 object 根');
      if (definition.parameters.additionalProperties !== false) throw new Error('parameters 应声明 additionalProperties: false');
      if (typeof definition.description !== 'string' || definition.description === '') throw new Error('缺少 description');
    });

    await test(toolName + '：输出 schema 通过 assertSupportedJsonSchema', async () => {
      if (definition.output === undefined) throw new Error('缺少 output');
      dshTools.assertSupportedJsonSchema(definition.output.schema);
      if (definition.output.schema.type !== 'object') throw new Error('output.schema 必须是 object 根');
    });

    await test(toolName + '：render 对示例值返回文本内容', async () => {
      const sample = sampleFor(definition.output.schema);
      const violations = dshTools.validateJsonSchemaValue(definition.output.schema, sample);
      if (violations.length > 0) throw new Error('示例值不合法：' + violations.join('; '));
      const rendered = definition.output.render({}, sample);
      if (!Array.isArray(rendered) || rendered.length === 0) throw new Error('render 未返回内容数组');
      const first = rendered[0];
      if (first === null || typeof first !== 'object' || first.type !== 'text' || typeof first.text !== 'string') {
        throw new Error('render 第一项不是文本块');
      }
      if (first.text.length === 0) throw new Error('render 返回了空文本');
    });

    await test(toolName + '：isConcurrencySafe 存在', async () => {
      if (typeof definition.isConcurrencySafe !== 'function') throw new Error('缺少 isConcurrencySafe');
      definition.isConcurrencySafe();
    });
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log('\n通过 ' + passed + ' 项，失败 ' + failures.length + ' 项');
if (failures.length > 0) {
  for (const failure of failures) console.log('- ' + failure.name + '：' + failure.message);
  process.exitCode = 1;
}
// @AI-End rG4wQ 20261104 DSH
