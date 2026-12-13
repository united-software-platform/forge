// Задача 1.2 изменения model-change-v2-bridge: контракт текста моста Рабочего
// процесса. Умолчание адреса и имя переменной токена равны константам сетевого
// транспорта сервера; мост импортирует только встроенные модули node:, без
// require и динамического импорта; в тексте нет абсолютных путей и обращений
// к src/data-model. Самопроверка — на строках с import, абсолютным путём и
// src/data-model проверяющие функции находят нарушение.
//
// Задача 1.3: поведение моста. Паритет с мостом сервера на одноразовом сервере
// (свободный порт, тестовый токен) — равенство кода, stdout и stderr на семи
// вызовах; собственные отказы кодом 3 с причиной; копия файла моста в другом
// каталоге даёт тот же результат; макет сервера с выводом 2 МиБ — вывод доходит
// целиком. Ни один тест не обращается к порту сервера по умолчанию и к рабочему
// токену.
//
// Задача 3.2 изменения model-change-delivery: подкоманда deliver. На макете
// сервера — полный набор, неверная сумма, неполный комплект, путь набора через
// файл, откат после неудачной записи, отказ команды сервера; на одноразовом
// сервере — доставка учебного проекта (kit/ байт-в-байт равен комплекту
// export --dest), повторная доставка, посторонние файлы в назначении, проект
// без Данных наката, отказы вызова; подкоманда inspect — осмотр назначения без
// обращения к серверу.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import {
  HTTP_DEFAULT_ADDRESS,
  HTTP_TOKEN_VARIABLE,
} from '../../../src/data-model/tools/infrastructure/mcp/serve.ts';
import { TOOL_NAMES } from '../../../src/data-model/tools/domain/tool.ts';

const bridgePath = join(import.meta.dirname, '../../../.zcode/workflows/forge-bridge.mjs');
const bridgeText = readFileSync(bridgePath, 'utf8');
const cli = join(import.meta.dirname, '../../../src/data-model/tools/cli.ts');
const applyCli = join(import.meta.dirname, '../../../src/data-model/apply/cli.ts');
const forgeRoot = join(import.meta.dirname, '../../..');

/** Путь учебного проекта относительно корня forge — мост передаёт его серверу. */
const supportProject = 'tests/support/project';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Запуск сценария node — моста процесса, моста сервера или копии моста. */
function runScript(script: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env, cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** Свободный порт: слушаем на нуле, освобождаем и отдаём номер. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close();
        reject(new Error('не удалось занять свободный порт'));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

/** Импорты текста: спецификаторы статических import, число динамических import и require. */
function findImports(text: string): { specifiers: string[]; dynamic: number; requires: number } {
  const specifiers = [...text.matchAll(/^\s*import\s[^;]*?\sfrom\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  return {
    specifiers,
    dynamic: (text.match(/\bimport\s*\(/g) ?? []).length,
    requires: (text.match(/\brequire\s*\(/g) ?? []).length,
  };
}

/** Спецификатор — встроенный модуль node: и только он. */
function isBuiltin(specifier: string): boolean {
  return /^node:[a-z/-]+$/.test(specifier);
}

/** Имена инструментов, которые мост передаёт серверу в вызове invoke. */
function invokedTools(text: string): string[] {
  return [...text.matchAll(/\binvoke\('([a-z_]+)'/g)].map((match) => match[1]);
}

/** Абсолютный путь — строковый литерал, начинающийся с косой черты. */
function findAbsolutePaths(text: string): string[] {
  const matches = text.match(/(['"`])\/[^\s'"`]/g);
  return matches === null ? [] : [...matches];
}

/** Обращение к дереву исходников forge. */
function findForgeTree(text: string): string[] {
  return text.includes('src/data-model') ? ['src/data-model'] : [];
}

test('умолчание адреса моста равно HTTP_DEFAULT_ADDRESS сервера', () => {
  assert.equal(bridgeText.includes(`'${HTTP_DEFAULT_ADDRESS}'`), true);
});

test('имя переменной токена равно HTTP_TOKEN_VARIABLE сервера', () => {
  assert.equal(bridgeText.includes(`'${HTTP_TOKEN_VARIABLE}'`), true);
});

test('мост импортирует только встроенные модули node:, без require и динамического импорта', () => {
  const { specifiers, dynamic, requires } = findImports(bridgeText);
  assert.ok(specifiers.length > 0, 'мост пользуется встроенными модулями');
  assert.deepEqual(specifiers.filter((specifier) => !isBuiltin(specifier)), []);
  assert.equal(dynamic, 0, 'динамический импорт запрещён');
  assert.equal(requires, 0, 'require запрещён');
});

test('инструменты, которые вызывает мост, входят в перечень сервера', () => {
  const names = invokedTools(bridgeText);
  assert.ok(names.includes('read_apply_data_kit'), 'доставка читает комплект');
  assert.deepEqual(names.filter((name) => !TOOL_NAMES.includes(name as (typeof TOOL_NAMES)[number])), []);
});

test('в тексте моста нет абсолютных путей', () => {
  assert.deepEqual(findAbsolutePaths(bridgeText), []);
});

test('в тексте моста нет src/data-model', () => {
  assert.deepEqual(findForgeTree(bridgeText), []);
});

test('самопроверка: проверяющие функции находят каждое нарушение', () => {
  const violating: [string, string][] = [
    ['пакет', "import lodash from 'lodash';"],
    ['встроенный модуль без префикса node:', "import { readFileSync } from 'fs';"],
    ['require', "const fs = require('node:fs');"],
    ['динамический импорт', "const fs = await import('node:fs');"],
    ['абсолютный путь в одинарных кавычках', "const cli = '/home/user/forge/cli.ts';"],
    ['абсолютный путь в двойных кавычках', 'const bridge = "/usr/local/bin/forge-bridge.mjs";'],
    ['обращение к дереву forge', 'run("src/data-model/tools/cli.ts", ["call"]);'],
  ];
  for (const [label, line] of violating) {
    const imports = findImports(line);
    if (imports.specifiers.length > 0) {
      assert.ok(imports.specifiers.some((specifier) => !isBuiltin(specifier)), `строка с ${label} не найдена проверяющей функцией`);
    } else if (label === 'require') {
      assert.ok(imports.requires >= 1, `строка с ${label} не найдена проверяющей функцией`);
    } else if (label === 'динамический импорт') {
      assert.ok(imports.dynamic >= 1, `строка с ${label} не найдена проверяющей функцией`);
    } else if (label.startsWith('абсолютный путь')) {
      assert.ok(findAbsolutePaths(line).length >= 1, `строка с ${label} не найдена проверяющей функцией`);
    } else {
      assert.ok(findForgeTree(line).length >= 1, `строка с ${label} не найдена проверяющей функцией`);
    }
  }
  // Чистые строки нарушений не находят.
  assert.deepEqual(findImports("import { readFile } from 'node:fs/promises';\nconst address = DEFAULT_ADDRESS;"), {
    specifiers: ['node:fs/promises'],
    dynamic: 0,
    requires: 0,
  });
  assert.deepEqual(findAbsolutePaths("const base = 'http://' + address;"), []);
  assert.deepEqual(findForgeTree('call("model_check", { project });'), []);
});

// Одноразовый сервер Инструментов: свободный порт, тестовый токен.
let serverPort = 0;
const serverToken = `bridge-parity-${Math.random().toString(36).slice(2)}`;
let serverEnv: NodeJS.ProcessEnv = process.env;
let server: ReturnType<typeof spawn> | undefined;

before(async () => {
  serverPort = await freePort();
  serverEnv = { ...process.env, [HTTP_TOKEN_VARIABLE]: serverToken };
  server = spawn(process.execPath, [cli, 'serve', '--http', `127.0.0.1:${serverPort}`], {
    env: serverEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      const probe = await fetch(`http://127.0.0.1:${serverPort}/`, {
        method: 'POST',
        headers: { authorization: 'Bearer nope', 'content-type': 'application/json' },
        body: '{}',
      });
      await probe.text();
      break;
    } catch {
      if (Date.now() >= deadline) {
        throw new Error('сервер не поднялся за 15 с');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
});

after(() => new Promise<void>((resolve) => {
  if (server === undefined) {
    resolve();
    return;
  }
  server.on('close', () => resolve());
  server.kill('SIGTERM');
}));

/** Вызов моста Рабочего процесса на одноразовом сервере. */
function callBridge(name: string, args: unknown, env: NodeJS.ProcessEnv = serverEnv): Promise<RunResult> {
  return runScript(bridgePath, ['call', name, JSON.stringify(args), '--http', `127.0.0.1:${serverPort}`], env);
}

/** Вызов моста сервера на одноразовом сервере. */
function callServerBridge(name: string, args: unknown): Promise<RunResult> {
  return runScript(cli, ['call', name, JSON.stringify(args), '--http', `127.0.0.1:${serverPort}`], serverEnv);
}

test('паритет с мостом сервера: семь вызовов — равные код, stdout и stderr', async () => {
  const calls: [string, string, Record<string, unknown>][] = [
    ['чтение', 'read_draft', { project: supportProject }],
    ['комплект документом', 'read_apply_data_kit', { project: supportProject }],
    ['команда с кодом 0', 'model_check', { project: supportProject }],
    ['код 1 Инструмента', 'model_add_entity', { project: '.tmp/forge-bridge-bad-entity', entity: 'заказ' }],
    ['неизвестный инструмент', 'model_explode', {}],
    ['аргумент вне схемы', 'read_draft', { project: supportProject, nope: 1 }],
    ['путь с ..', 'read_draft', { project: 'tests/../outside' }],
  ];
  for (const [label, name, args] of calls) {
    const viaServer = await callServerBridge(name, args);
    const viaWorkflow = await callBridge(name, args);
    assert.deepEqual(viaWorkflow, viaServer, `вызов «${label}» разошёлся у мостов`);
  }
});

test('токен не задан: код 3 и имя переменной в stderr', async () => {
  const env = { ...process.env } as Record<string, string | undefined>;
  delete env[HTTP_TOKEN_VARIABLE];
  const port = await freePort();
  const result = await runScript(bridgePath, ['call', 'model_check', '{}', '--http', `127.0.0.1:${port}`], env);
  assert.equal(result.code, 3);
  assert.match(result.stderr, new RegExp(HTTP_TOKEN_VARIABLE));
});

test('чужой токен: код 3 и имя переменной в stderr', async () => {
  const env = { ...process.env, [HTTP_TOKEN_VARIABLE]: `wrong-${Math.random().toString(36).slice(2)}` };
  const result = await callBridge('model_check', {}, env);
  assert.equal(result.code, 3);
  assert.match(result.stderr, new RegExp(HTTP_TOKEN_VARIABLE));
});

test('закрытый порт: код 3 и причина в stderr', async () => {
  const port = await freePort();
  const result = await runScript(
    bridgePath,
    ['call', 'model_check', '{}', '--http', `127.0.0.1:${port}`],
    { ...process.env, [HTTP_TOKEN_VARIABLE]: serverToken },
  );
  assert.equal(result.code, 3);
  assert.match(result.stderr, /никто не слушает|соединение отклонено/);
});

test('аргументы не JSON: код 3 и причина в stderr', async () => {
  const port = await freePort();
  const result = await runScript(
    bridgePath,
    ['call', 'model_check', '{не json}', '--http', `127.0.0.1:${port}`],
    { ...process.env, [HTTP_TOKEN_VARIABLE]: serverToken },
  );
  assert.equal(result.code, 3);
  assert.match(result.stderr, /JSON/);
});

test('копия файла моста в другом каталоге даёт тот же результат', async () => {
  const copyDir = mkdtempSync(join(forgeRoot, '.tmp/forge-bridge-copy-'));
  const copyPath = join(copyDir, 'forge-bridge.mjs');
  copyFileSync(bridgePath, copyPath);
  try {
    const viaCopy = await runScript(
      copyPath,
      ['call', 'read_draft', JSON.stringify({ project: supportProject }), '--http', `127.0.0.1:${serverPort}`],
      serverEnv,
      copyDir,
    );
    const viaOriginal = await callBridge('read_draft', { project: supportProject });
    assert.deepEqual(viaCopy, viaOriginal);
  } finally {
    rmSync(copyDir, { recursive: true, force: true });
  }
});

test('макет сервера с выводом 2 МиБ: вывод доходит целиком', async () => {
  const payload = { files: [{ path: 'big.txt', content: 'x'.repeat(2 * 1024 * 1024) }] };
  const token = `mock-${Math.random().toString(36).slice(2)}`;
  const mock = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c));
    req.on('end', () => {
      const message = JSON.parse(body) as { id?: number; method: string };
      if (message.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'mock', version: '0.0.0' } },
          }),
        );
        return;
      }
      if (message.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { content: [{ type: 'text', text: 'ok' }], structuredContent: payload },
        }),
      );
    });
  });
  const port = await new Promise<number>((resolve, reject) => {
    mock.once('error', reject);
    mock.listen(0, '127.0.0.1', () => {
      const address = mock.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('макет не поднялся'));
        return;
      }
      resolve(address.port);
    });
  });
  try {
    const result = await runScript(
      bridgePath,
      ['call', 'read_draft', '{}', '--http', `127.0.0.1:${port}`],
      { ...process.env, [HTTP_TOKEN_VARIABLE]: token },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${JSON.stringify(payload, null, 2)}\n`);
  } finally {
    mock.close();
  }
});

// --- Доставка: задача 3.2 изменения model-change-delivery ----------------------

/** Одноразовый рабочий каталог внутри .tmp/ — проект, из которого запущен процесс. */
function makeWorkspace(label: string): string {
  return mkdtempSync(join(forgeRoot, `.tmp/forge-bridge-${label}-`));
}

/** Файлы каталога рекурсивно — пути относительно корня, по именам. */
async function listFiles(root: string, dir = root): Promise<string[]> {
  const files: string[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(root, full)));
    } else {
      files.push(full.slice(root.length + 1));
    }
  }
  return files;
}

/** Доставка мостом Рабочего процесса из рабочего каталога на сервер по адресу-порт. */
function deliverBridge(args: unknown, cwd: string, env: NodeJS.ProcessEnv = serverEnv, port = serverPort): Promise<RunResult> {
  return runScript(bridgePath, ['deliver', JSON.stringify(args), '--http', `127.0.0.1:${port}`], env, cwd);
}

interface MockFile {
  path: string;
  size: number;
  sha256: string;
  content?: string;
  contentBase64?: string;
}

interface DeliverySummary {
  destination: string;
  files: { path: string; source: string; size: number; sha256: string }[];
  removed: string[];
}

function textFile(path: string, content: string): MockFile {
  return {
    path,
    size: Buffer.byteLength(content, 'utf8'),
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    content,
  };
}

/** Ответ сервера — результат команды; stdout передан строкой. */
function commandAnswer(exitCode: number, stdout: string, stderr = ''): unknown {
  return {
    content: [{ type: 'text', text: 'ok' }],
    structuredContent: { command: 'node cli.ts', exitCode, stdout, stderr },
  };
}

/** Ответ сервера — перечень файлов чтения. */
function filesAnswer(files: MockFile[]): unknown {
  return { content: [{ type: 'text', text: 'ok' }], structuredContent: { files } };
}

/** Модуль модели макета — с обязательными частями. */
function mockModelFiles(): MockFile[] {
  return [textFile('buf.yaml', 'version: v2\n'), textFile('proto/m/model.proto', 'syntax = "proto3";\n')];
}

/** Комплект макета — с обязательными частями; драйвер — двоичным. */
const MOCK_JAR = Buffer.from([0xca, 0xfe, 0xba, 0xbe]);
function mockKitFiles(): MockFile[] {
  return [
    textFile('changelogs/root-changelog.xml', '<root/>\n'),
    textFile('opensearch/order.json', '{}\n'),
    {
      path: 'liquibase_libs/driver.jar',
      size: MOCK_JAR.length,
      sha256: createHash('sha256').update(MOCK_JAR).digest('hex'),
      contentBase64: MOCK_JAR.toString('base64'),
    },
    textFile('README.md', '# Комплект Данных наката\n'),
    textFile('apply.sh', '#!/usr/bin/env bash\n'),
    textFile('manifest.json', `${JSON.stringify({ origin: 'макет', files: [] })}\n`),
  ];
}

/** Обработчик макета: read_draft — модуль, read_apply_data_kit — комплект или отказ команды. */
function mockAnswer(
  model: MockFile[],
  kit: MockFile[] | { code: number; stderr: string },
): (name: string) => unknown {
  return (name) => {
    if (name === 'read_draft') {
      return filesAnswer(model);
    }
    if (name === 'read_apply_data_kit') {
      return Array.isArray(kit) ? commandAnswer(0, JSON.stringify({ files: kit })) : commandAnswer(kit.code, '', kit.stderr);
    }
    return { isError: true, content: [{ type: 'text', text: `инструмент неизвестен: ${name}` }] };
  };
}

/** Макет сервера Инструментов: каждый вызов отвечает результатом обработчика по имени инструмента. */
async function startMockServer(answer: (name: string) => unknown): Promise<{ port: number; close: () => Promise<void> }> {
  const mock = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c));
    req.on('end', () => {
      const message = JSON.parse(body) as { id?: number; method: string; params?: { name?: string } };
      if (message.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'mock', version: '0.0.0' } },
          }),
        );
        return;
      }
      if (message.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer(message.params?.name ?? '') }));
    });
  });
  const port = await new Promise<number>((resolve, reject) => {
    mock.once('error', reject);
    mock.listen(0, '127.0.0.1', () => {
      const address = mock.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('макет не поднялся'));
        return;
      }
      resolve(address.port);
    });
  });
  return { port, close: () => new Promise<void>((resolve) => mock.close(() => resolve())) };
}

function mockEnv(port: number): NodeJS.ProcessEnv {
  return { ...process.env, [HTTP_TOKEN_VARIABLE]: `mock-${port}` };
}

test('deliver на макете: полный набор записан, двоичный драйвер восстановлен, код 0', async () => {
  const mock = await startMockServer(mockAnswer(mockModelFiles(), mockKitFiles()));
  const workspace = makeWorkspace('mock');
  try {
    const result = await deliverBridge({ project: 'p', destination: 'models/m' }, workspace, mockEnv(mock.port), mock.port);
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout) as DeliverySummary;
    assert.equal(summary.destination, 'models/m');
    assert.deepEqual(summary.removed, []);
    assert.equal(summary.files.length, mockModelFiles().length + mockKitFiles().length);

    const root = join(workspace, 'models/m');
    assert.deepEqual(await listFiles(root), [
      '.forge-delivery.json',
      'kit/README.md',
      'kit/apply.sh',
      'kit/changelogs/root-changelog.xml',
      'kit/liquibase_libs/driver.jar',
      'kit/manifest.json',
      'kit/opensearch/order.json',
      'model/buf.yaml',
      'model/proto/m/model.proto',
    ]);
    assert.ok((await readFile(join(root, 'kit/liquibase_libs/driver.jar'))).equals(MOCK_JAR), 'двоичный файл — теми же байтами');
    assert.ok((await stat(join(root, 'kit/apply.sh'))).mode & 0o111, 'apply.sh исполняемый');
    for (const file of summary.files) {
      assert.equal(createHash('sha256').update(await readFile(join(root, file.path))).digest('hex'), file.sha256, file.path);
    }
    const record = JSON.parse(await readFile(join(root, '.forge-delivery.json'), 'utf8')) as { project: string; files: { path: string }[] };
    assert.equal(record.project, 'p');
    assert.deepEqual(record.files.map((file) => file.path).sort(), summary.files.map((file) => file.path).sort());
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver на макете: сумма из ответа не сошлась — код 4, ничего не записано', async () => {
  const model = mockModelFiles();
  model[0] = { ...model[0], sha256: '0'.repeat(64) };
  const mock = await startMockServer(mockAnswer(model, mockKitFiles()));
  const workspace = makeWorkspace('badsum');
  try {
    const result = await deliverBridge({ project: 'p', destination: 'models/m' }, workspace, mockEnv(mock.port), mock.port);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /контрольная сумма не сошлась: buf\.yaml/);
    assert.equal(existsSync(join(workspace, 'models')), false, 'назначение не создано');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver на макете: неполный комплект — код 4 с именами отсутствующего', async () => {
  const kit = mockKitFiles().filter((file) => !file.path.startsWith('liquibase_libs/') && file.path !== 'apply.sh');
  const mock = await startMockServer(mockAnswer(mockModelFiles(), kit));
  const workspace = makeWorkspace('partial');
  try {
    const result = await deliverBridge({ project: 'p', destination: 'models/m' }, workspace, mockEnv(mock.port), mock.port);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /комплект: нет apply\.sh/);
    assert.match(result.stderr, /комплект: нет пакетов драйвера/);
    assert.equal(existsSync(join(workspace, 'models')), false);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver на макете: путь набора проходит через файл — код 4 до записи, ничего не записано', async () => {
  const kit = [...mockKitFiles(), textFile('x', 'файл\n'), textFile('x/y', 'файл по пути через файл\n')];
  const mock = await startMockServer(mockAnswer(mockModelFiles(), kit));
  const workspace = makeWorkspace('collision');
  try {
    const result = await deliverBridge({ project: 'p', destination: 'models/m' }, workspace, mockEnv(mock.port), mock.port);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /комплект: файл набора — каталог другого файла: x/);
    assert.deepEqual(await listFiles(workspace), []);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver на макете: запись не удалась посреди набора — код 2, файлы доставки убраны', { skip: process.getuid?.() === 0 }, async () => {
  const mock = await startMockServer(mockAnswer(mockModelFiles(), mockKitFiles()));
  const workspace = makeWorkspace('locked');
  // Каталог для Index JSON записан заранее и закрыт на запись: модель и changelog
  // записываются, Index JSON — нет.
  const locked = join(workspace, 'models/m/kit/opensearch');
  mkdirSync(locked, { recursive: true });
  chmodSync(locked, 0o500);
  try {
    const result = await deliverBridge({ project: 'p', destination: 'models/m' }, workspace, mockEnv(mock.port), mock.port);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /не удалось записать kit\/opensearch\/order\.json/);
    assert.deepEqual(await listFiles(join(workspace, 'models/m')), [], 'наполовину записанного набора не осталось');
  } finally {
    chmodSync(locked, 0o700);
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver на макете: сервер не собрал комплект — код команды и её причина', async () => {
  const mock = await startMockServer(
    mockAnswer(mockModelFiles(), { code: 1, stderr: 'Данные наката неполны: нет changelogs/root-changelog.xml\n' }),
  );
  const workspace = makeWorkspace('nokit');
  try {
    const result = await deliverBridge({ project: 'p', destination: 'models/m' }, workspace, mockEnv(mock.port), mock.port);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /root-changelog\.xml/);
    assert.equal(existsSync(join(workspace, 'models')), false);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: учебный проект — model/ и kit/ записаны, kit/ байт-в-байт равен комплекту export --dest', async () => {
  const workspace = makeWorkspace('deliver');
  const exported = mkdtempSync(join(forgeRoot, '.tmp/forge-bridge-export-'));
  try {
    const result = await deliverBridge({ project: supportProject, destination: 'models/example' }, workspace);
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout) as DeliverySummary;
    const root = join(workspace, 'models/example');

    const model = summary.files.filter((file) => file.source === 'model').map((file) => file.path.slice('model/'.length));
    assert.ok(model.includes('buf.yaml') && model.includes('forge.yaml'), 'модуль целиком');
    assert.ok(model.includes('vendor/googleapis/google/type/date.proto'), 'vendor/ — без него модуль не компилируется');
    assert.ok(model.some((path) => path.startsWith('proto/') && path.endsWith('model.proto')));

    const kitRun = await runScript(applyCli, [supportProject, 'export', '--dest', exported], serverEnv, forgeRoot);
    assert.equal(kitRun.code, 0, kitRun.stderr);
    const kitRoot = join(root, 'kit');
    assert.deepEqual(await listFiles(kitRoot), await listFiles(exported));
    for (const path of await listFiles(exported)) {
      assert.ok((await readFile(join(exported, path))).equals(await readFile(join(kitRoot, path))), path);
    }
    assert.ok((await stat(join(kitRoot, 'apply.sh'))).mode & 0o111, 'apply.sh исполняемый');

    for (const file of summary.files) {
      assert.equal(createHash('sha256').update(await readFile(join(root, file.path))).digest('hex'), file.sha256, file.path);
    }
    const record = JSON.parse(await readFile(join(root, '.forge-delivery.json'), 'utf8')) as { project: string };
    assert.equal(record.project, supportProject);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(exported, { recursive: true, force: true });
  }
});

test('deliver повторно: файл прежней доставки исчезнувший из комплекта удалён, прочие файлы не тронуты', async () => {
  const workspace = makeWorkspace('repeat');
  try {
    const first = await deliverBridge({ project: supportProject, destination: 'models/example' }, workspace);
    assert.equal(first.code, 0, first.stderr);
    const root = join(workspace, 'models/example');

    // Прежняя доставка записала файл, которого в новом комплекте нет; рядом — чужой файл вне model/ и kit/.
    const stale = 'kit/liquibase_libs/old/nested.jar';
    mkdirSync(join(root, 'kit/liquibase_libs/old'));
    writeFileSync(join(root, stale), 'старый пакет');
    writeFileSync(join(root, 'NOTES.md'), 'заметка потребителя');
    const recordPath = join(root, '.forge-delivery.json');
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as { files: unknown[] };
    writeFileSync(recordPath, JSON.stringify({ ...record, files: [...record.files, { path: stale, sha256: 'x', size: 1 }] }));

    const second = await deliverBridge({ project: supportProject, destination: 'models/example' }, workspace);
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual((JSON.parse(second.stdout) as DeliverySummary).removed, [stale]);
    assert.equal(existsSync(join(root, stale)), false, 'файл прежней доставки удалён');
    assert.equal(existsSync(join(root, 'kit/liquibase_libs/old')), false, 'опустевший каталог убран');
    assert.equal(await readFile(join(root, 'NOTES.md'), 'utf8'), 'заметка потребителя', 'файл вне model/ и kit/ не тронут');
    assert.equal(
      (JSON.parse(await readFile(recordPath, 'utf8')) as { files: { path: string }[] }).files.some((file) => file.path === stale),
      false,
      'запись доставки называет файлы новой доставки',
    );

    // Запись доставки утрачена, файлы те же: повторная запись тем же содержимым — не чужая.
    rmSync(recordPath);
    const third = await deliverBridge({ project: supportProject, destination: 'models/example' }, workspace);
    assert.equal(third.code, 0, third.stderr);
    assert.equal(existsSync(recordPath), true, 'запись доставки восстановлена');
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: посторонние файлы в назначении — код 4 до записи, ни один файл не изменён', async () => {
  const workspace = makeWorkspace('foreign');
  try {
    const root = join(workspace, 'models/example');
    mkdirSync(join(root, 'kit'), { recursive: true });
    writeFileSync(join(root, 'kit/notes.txt'), 'заметка потребителя');
    // Файл по пути комплекта с чужим содержимым доставка переписала бы — тоже посторонний.
    writeFileSync(join(root, 'kit/README.md'), 'своя инструкция');
    const result = await deliverBridge({ project: supportProject, destination: 'models/example' }, workspace);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /kit\/notes\.txt — не из комплекта и не записан доставкой/);
    assert.match(result.stderr, /kit\/README\.md — не записан доставкой, а содержимое отличается от доставляемого/);
    assert.equal(await readFile(join(root, 'kit/notes.txt'), 'utf8'), 'заметка потребителя');
    assert.equal(await readFile(join(root, 'kit/README.md'), 'utf8'), 'своя инструкция');
    assert.equal(existsSync(join(root, 'model')), false, 'модель не записана');
    assert.equal(existsSync(join(root, '.forge-delivery.json')), false, 'запись доставки не создана');
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: проект без Данных наката — код 1 с причиной, в назначение ничего не записано', async () => {
  const project = `.tmp/forge-bridge-empty-${process.pid}`;
  const formed = await callBridge('model_init', { project, package: 'forge.bridge.empty' });
  assert.equal(formed.code, 0, formed.stderr);
  const workspace = makeWorkspace('empty');
  try {
    const result = await deliverBridge({ project, destination: 'models/empty' }, workspace);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /root-changelog\.xml/);
    assert.equal(existsSync(join(workspace, 'models/empty')), false);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(join(forgeRoot, project), { recursive: true, force: true });
  }
});

test('deliver: аргументы вне схемы и назначение вне рабочего каталога — код 3', async () => {
  const workspace = makeWorkspace('args');
  try {
    for (const args of [
      { project: supportProject },
      { project: supportProject, destination: 'models/x', extra: 1 },
      { project: supportProject, destination: '..' },
      { project: supportProject, destination: 'models/../../x' },
    ]) {
      const result = await deliverBridge(args, workspace);
      assert.equal(result.code, 3, JSON.stringify(args));
      assert.equal(result.stderr.includes('вызов:') || result.stderr.includes('каталог назначения'), true, result.stderr);
    }
    assert.deepEqual(await listFiles(workspace), []);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: токен не задан и сервер недоступен — код 3 с причиной', async () => {
  const workspace = makeWorkspace('offline');
  const noToken = { ...process.env } as Record<string, string | undefined>;
  delete noToken[HTTP_TOKEN_VARIABLE];
  try {
    const result = await deliverBridge({ project: supportProject, destination: 'models/x' }, workspace, noToken);
    assert.equal(result.code, 3);
    assert.match(result.stderr, new RegExp(HTTP_TOKEN_VARIABLE));

    const port = await freePort();
    const closed = await deliverBridge(
      { project: supportProject, destination: 'models/x' },
      workspace,
      { ...process.env, [HTTP_TOKEN_VARIABLE]: serverToken },
      port,
    );
    assert.equal(closed.code, 3);
    assert.match(closed.stderr, /никто не слушает|соединение отклонено/);
    assert.deepEqual(await listFiles(workspace), []);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

/** Осмотр назначения мостом Рабочего процесса — без обращения к серверу. */
function inspectBridge(destination: string, cwd: string): Promise<RunResult> {
  return runScript(bridgePath, ['inspect', destination], process.env, cwd);
}

test('inspect: назначение годится — код 0 и имя назначения без пустых сегментов', async () => {
  const workspace = makeWorkspace('inspect');
  try {
    const result = await inspectBridge('models/./x/', workspace);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { destination: 'models/x' });
    assert.deepEqual(await listFiles(workspace), [], 'осмотр ничего не создаёт');
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('inspect: назначение вне рабочего каталога или без аргумента — код 3', async () => {
  const workspace = makeWorkspace('inspect-path');
  try {
    for (const argv of [['..'], ['a/../../b'], []]) {
      const result = await runScript(bridgePath, ['inspect', ...argv], process.env, workspace);
      assert.equal(result.code, 3, argv.join(' '));
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('inspect: корень модуля buf, model/ — файл и назначение — файл — код 4 с причинами', async () => {
  const workspace = makeWorkspace('inspect-bad');
  try {
    mkdirSync(join(workspace, 'a'), { recursive: true });
    writeFileSync(join(workspace, 'a/buf.yaml'), 'version: v2\n');
    const moduleRoot = await inspectBridge('a', workspace);
    assert.equal(moduleRoot.code, 4);
    assert.match(moduleRoot.stderr, /корень модуля buf/);
    assert.equal(readFileSync(join(workspace, 'a/buf.yaml'), 'utf8'), 'version: v2\n', 'осмотр ничего не меняет');

    mkdirSync(join(workspace, 'b'));
    writeFileSync(join(workspace, 'b/model'), 'файл');
    const notDirectory = await inspectBridge('b', workspace);
    assert.equal(notDirectory.code, 4);
    assert.match(notDirectory.stderr, /model в назначении — не каталог/);

    writeFileSync(join(workspace, 'c'), 'файл');
    const file = await inspectBridge('c', workspace);
    assert.equal(file.code, 4);
    assert.match(file.stderr, /назначение c — не каталог/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver на макете: назначение — корень модуля buf — код 4 до записи', async () => {
  const mock = await startMockServer(mockAnswer(mockModelFiles(), mockKitFiles()));
  const workspace = makeWorkspace('module-root');
  try {
    mkdirSync(join(workspace, 'models/m'), { recursive: true });
    writeFileSync(join(workspace, 'models/m/buf.yaml'), 'version: v2\n');
    const result = await deliverBridge({ project: 'p', destination: 'models/m' }, workspace, mockEnv(mock.port), mock.port);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /корень модуля buf/);
    assert.deepEqual(await listFiles(join(workspace, 'models/m')), ['buf.yaml'], 'в назначении остался только прежний buf.yaml');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('в тексте тестов нет порта сервера по умолчанию', () => {
  const testText = readFileSync(join(import.meta.dirname, 'forge-bridge.test.ts'), 'utf8');
  assert.equal(testText.includes('87' + '65'), false);
});
