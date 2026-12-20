// Задача 1.1 изменения model-change-s3: копия подписи SigV4 в мосту
// воспроизводит вектор get-vanilla из набора тестов подписи AWS — мост не
// импортирует код forge, обе копии подписи проверяются одним вектором.
// Заголовки запросов к S3 макет сверяет с подписью операции «Версионирование».
//
// Задача 1.2: подкоманда deliver читает опубликованную Версию модели из S3 по
// ссылке — манифест сверяется со ссылкой, комплект доставляется байт-в-байт;
// к серверу MCP доставка не обращается. Отказы: ключи не заданы, доступ не
// выдан, S3 недоступен — код 3; сумма манифеста разошлась со ссылкой, Версия
// модели не опубликована, неполный комплект, посторонние файлы — код 4.
// Ключи доступа S3 в тестах — тестовые, не секреты окружения.
//
// Задача 1.3: контракт текста моста. Умолчание адреса и имя переменной токена
// равны константам сетевого транспорта сервера; переменные S3 и умолчания —
// те же, что у операции «Версионирование»; мост импортирует только встроенные
// модули node:, без require и динамического импорта; в тексте нет абсолютных
// путей и обращений к src/data-model. Ни один тест не обращается к порту
// сервера по умолчанию и к рабочему токену.
//
// Прежние проверки сохранены: паритет с мостом сервера на одноразовом сервере
// — равенство кода, stdout и stderr; собственные отказы кодом 3; копия файла
// моста в другом каталоге даёт тот же результат; макет с выводом 2 МиБ;
// осмотр назначения подкомандой inspect — без обращения к серверу.
//
// Задача 5.1 изменения apply-data-per-project: доставка читает раскладку 5 —
// манифест один, в корне адреса проекта models/<проект>/, записи — пути от
// корня бакета; файлы размещаются по правилу раскладки, манифест комплекта
// мост собирает из манифеста проекта и описания упаковки. Ссылка прежних
// раскладок — с именем модели — и иная раскладка отвергаются до записи.
// Задача 5.2: соответствие моста домену — размещение файлов кейсов, включая
// манифест проекта с двумя моделями, равно kitPathOf «Версионирования».

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  HTTP_DEFAULT_ADDRESS,
  HTTP_TOKEN_VARIABLE,
} from '../../../src/data-model/tools/infrastructure/mcp/serve.ts';
import { TOOL_NAMES } from '../../../src/data-model/tools/domain/tool.ts';
import { signS3Request } from '../../../src/data-model/versioning/infrastructure/s3-signature.ts';
import { LAYOUT, ModelAddress, kitPathOf as domainKitPathOf } from '../../../src/data-model/versioning/index.ts';
import { S3ModelStorage } from '../../../src/data-model/versioning/infrastructure/s3-storage.ts';
import type { S3ObjectStore } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';
import type { PublishedVersion, StoredFile, VersionPackaging } from '../../../src/data-model/versioning/domain/versioning.ts';

const bridgePath = join(import.meta.dirname, '../../../.zcode/workflows/forge-bridge.mjs');
const bridgeText = readFileSync(bridgePath, 'utf8');
const cli = join(import.meta.dirname, '../../../src/data-model/tools/cli.ts');
const applyCli = join(import.meta.dirname, '../../../src/data-model/apply/cli.ts');
const forgeRoot = join(import.meta.dirname, '../../..');

/** Путь учебного проекта относительно корня forge — источник модуля модели. */
const supportProject = 'tests/support/project';

/** Ключи доступа S3 в тестах моста — тестовые, не секреты окружения. */
const S3_ACCESS_KEY = 'bridge-test-access-key';
const S3_SECRET_KEY = 'bridge-test-secret-key';

/** Сумма пустого тела — подпись GET-запросов к S3. */
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Запуск сценария node — моста процесса, моста сервера или копии моста. */
function runScript(script: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env, cwd });
    // Куски собираются буферами и декодируются один раз: кусок может
    // разрезать многобайтный символ UTF-8 — поразрядное приращение строк
    // дало бы замену и другую длину.
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on('data', (c: Buffer) => stderrChunks.push(c));
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({ code, stdout: Buffer.concat(stdoutChunks).toString('utf8'), stderr: Buffer.concat(stderrChunks).toString('utf8') }),
    );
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

/** Абсолютный путь — строковый литерал, начинающийся с косой черты; шаблон
 *  с подстановкой ${…} — вычисляемый путь, не литеральный адрес машины. */
function findAbsolutePaths(text: string): string[] {
  const violations: string[] = [];
  for (const match of text.matchAll(/(['"`])\/[^\s'"`]+/g)) {
    if (match[1] === '`' && match[0].includes('${')) {
      continue;
    }
    violations.push(match[0]);
  }
  return violations;
}

/** Обращение к дереву исходников forge. */
function findForgeTree(text: string): string[] {
  return text.includes('src/data-model') ? ['src/data-model'] : [];
}

// --- Контракт текста моста: задача 1.3 ------------------------------------------

test('умолчание адреса моста равно HTTP_DEFAULT_ADDRESS сервера', () => {
  assert.equal(bridgeText.includes(`'${HTTP_DEFAULT_ADDRESS}'`), true);
});

test('имя переменной токена равно HTTP_TOKEN_VARIABLE сервера', () => {
  assert.equal(bridgeText.includes(`'${HTTP_TOKEN_VARIABLE}'`), true);
});

test('переменные S3 моста — те же имена, что у операции «Версионирование»', () => {
  for (const name of [
    'FORGE_S3_ENDPOINT',
    'FORGE_S3_BUCKET',
    'FORGE_S3_REGION',
    'FORGE_S3_ACCESS_KEY',
    'FORGE_S3_SECRET_KEY',
  ]) {
    assert.equal(bridgeText.includes(`'${name}'`), true, name);
  }
});

test('умолчания S3 моста — адрес из MINIO_PORT, бакет forge, регион us-east-1', () => {
  assert.equal(bridgeText.includes("process.env.MINIO_PORT ?? '9000'"), true);
  assert.equal(bridgeText.includes('http://127.0.0.1:${process.env.MINIO_PORT'), true);
  assert.equal(bridgeText.includes("'forge'"), true);
  assert.equal(bridgeText.includes("'us-east-1'"), true);
});

test('мост импортирует только встроенные модули node:, без require и динамического импорта', () => {
  const { specifiers, dynamic, requires } = findImports(bridgeText);
  assert.ok(specifiers.length > 0, 'мост пользуется встроенными модулями');
  assert.deepEqual(specifiers.filter((specifier) => !isBuiltin(specifier)), []);
  assert.equal(dynamic, 0, 'динамический импорт запрещён');
  assert.equal(requires, 0, 'require запрещён');
});

test('инструменты чтения моста входят в перечень сервера; комплект по MCP не читается', () => {
  assert.equal(bridgeText.includes('read_apply_data_kit'), false, 'доставка не читает комплект вызовом Инструмента');
  const set = bridgeText.match(/READ_TOOLS = new Set\(\[([^\]]*)\]\)/);
  assert.notEqual(set, null, 'в мосту есть перечень инструментов чтения');
  const names = (set?.[1] ?? '')
    .split(',')
    .map((name) => name.trim().replace(/^'|'$/g, ''))
    .filter((name) => name !== '');
  assert.deepEqual(names, ['read_draft', 'read_apply_data']);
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
    ['абсолютный путь в шаблоне без подстановки', 'const path = `/usr/local/bin/forge-bridge.mjs`;'],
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
  assert.deepEqual(findAbsolutePaths('const path = `/${bucket}/${key}`;'), [], 'вычисляемый шаблон — не литеральный адрес');
  assert.deepEqual(findForgeTree('call("model_check", { project });'), []);
});

// --- Копия подписи SigV4: задача 1.1 — вектор из набора AWS ---------------------

/** Копия моста как модуль — запуска подкоманды не происходит: тест прогоняет
 *  вектор подписи AWS через вторую копию подписи и сверяет вторую копию
 *  правила раскладки с доменной. */
interface BridgeCopy {
  amzTimestamp(date: Date): string;
  signSigV4(input: {
    method: string;
    path: string;
    headers: Record<string, string>;
    payload: Uint8Array;
    amzDate: string;
    accessKey: string;
    secretKey: string;
    region: string;
    service: string;
  }): Record<string, string>;
  kitPathOf(project: string, key: string): string;
}

async function importBridge(): Promise<BridgeCopy> {
  const copy = await import(pathToFileURL(bridgePath).href);
  return copy as unknown as BridgeCopy;
}

/** Вектор get-vanilla набора тестов подписи AWS: тот же вектор, что у
 *  операции «Версионирование», — обе копии подписи проверяются одним. */
const VECTOR = {
  credentials: {
    accessKey: 'AKIDEXAMPLE',
    // Секрет набора тестов подписи AWS — с плюсом; секрет из примеров
    // документации AWS (со слешем) — другой ключ.
    secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    service: 'service',
  },
  amzDate: '20150830T123600Z',
  method: 'GET',
  path: '/',
  headers: {
    host: 'example.amazonaws.com',
    'x-amz-date': '20150830T123600Z',
  } as Record<string, string>,
  authorization:
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
    'SignedHeaders=host;x-amz-date, ' +
    'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
};

test('копия подписи моста воспроизводит заголовок Authorization вектора get-vanilla', async () => {
  const bridge = await importBridge();
  const headers = bridge.signSigV4({
    method: VECTOR.method,
    path: VECTOR.path,
    headers: VECTOR.headers,
    payload: new Uint8Array(0),
    amzDate: VECTOR.amzDate,
    accessKey: VECTOR.credentials.accessKey,
    secretKey: VECTOR.credentials.secretKey,
    region: VECTOR.credentials.region,
    service: VECTOR.credentials.service,
  });
  assert.equal(headers.Authorization, VECTOR.authorization);
});

test('копия момента UTC моста даёт формат x-amz-date', async () => {
  const bridge = await importBridge();
  assert.equal(bridge.amzTimestamp(new Date('2015-08-30T12:36:00.999Z')), '20150830T123600Z');
});

// --- Подкоманда call: паритет с мостом сервера -----------------------------------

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
  // Собственная копия учебного проекта: параллельные тести регенерируют
  // его apply-data/ с текущими отметками времени — два вызова паритета
  // расходились бы на чужой записи.
  const parityProject = mkdtempSync(join(forgeRoot, '.tmp/forge-bridge-parity-'));
  cpSync(join(forgeRoot, supportProject), parityProject, { recursive: true });
  try {
    const project = relative(forgeRoot, parityProject);
    const calls: [string, string, Record<string, unknown>][] = [
      ['чтение', 'read_draft', { project }],
      ['комплект документом', 'read_apply_data_kit', { project }],
      ['команда с кодом 0', 'model_check', { project }],
      ['код 1 Инструмента', 'model_add_entity', { project: '.tmp/forge-bridge-bad-entity', entity: 'заказ' }],
      ['неизвестный инструмент', 'model_explode', {}],
      ['аргумент вне схемы', 'read_draft', { project, nope: 1 }],
      ['путь с ..', 'read_draft', { project: 'tests/../outside' }],
    ];
    for (const [label, name, args] of calls) {
      const viaServer = await callServerBridge(name, args);
      const viaWorkflow = await callBridge(name, args);
      assert.deepEqual(viaWorkflow, viaServer, `вызов «${label}» разошёлся у мостов`);
    }
  } finally {
    rmSync(parityProject, { recursive: true, force: true });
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

// --- Подкоманда deliver: задача 5.1 изменения s3-layout-4 — доставка по ссылке ---
//
// Приспособление раскладки 5: Версия модели проекта публикуется в макет S3 так,
// как её записывает операция «Версионирование» — манифест один, в корне адреса
// models/<проект>/, каждая запись — путь от корня бакета; упаковка — под суммой
// описания kit/<сумма>/ вне адреса проекта. Сценарии: «Комплект скачан»,
// «Правило раскладки», «Манифест комплекта собран», «Файл из области истории»,
// «Файл из области упаковки», «Версия прежней раскладки»,
// «Неподдерживаемая раскладка», «Посторонний файл».

/** Одноразовый рабочий каталог внутри .tmp/ — проект-потребитель. */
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

/** Файлы дерева рекурсивно с содержимым — пути относительно корня. */
async function readTree(root: string, dir = root, prefix = ''): Promise<{ path: string; bytes: Buffer }[]> {
  const files: { path: string; bytes: Buffer }[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...(await readTree(root, join(dir, entry.name), path)));
    } else {
      files.push({ path, bytes: await readFile(join(dir, entry.name)) });
    }
  }
  return files;
}

function sha256(bytes: Buffer | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Строка в регулярном выражении — знаки пути экранированы. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** Окружение доставки: тестовые ключи S3 и адрес макета — наследство
 *  окружения не берётся, чтобы тесты отсутствующих ключей не видели
 *  ключей, подложенных задачами mise. */
function s3Env(port: number, changes: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    FORGE_S3_ENDPOINT: `http://127.0.0.1:${port}`,
    FORGE_S3_BUCKET: 'forge',
    FORGE_S3_REGION: 'us-east-1',
    FORGE_S3_ACCESS_KEY: S3_ACCESS_KEY,
    FORGE_S3_SECRET_KEY: S3_SECRET_KEY,
  };
  for (const [name, value] of Object.entries(changes)) {
    if (value === undefined) {
      delete env[name];
    } else {
      env[name] = value;
    }
  }
  return env;
}

/** Доставка мостом Рабочего процесса — без наследства окружения. */
function deliverBridge(
  args: unknown,
  cwd: string,
  env: NodeJS.ProcessEnv,
  extra: readonly string[] = [],
): Promise<RunResult> {
  return runScript(bridgePath, ['deliver', JSON.stringify(args), ...extra], env, cwd);
}

interface DeliverySummary {
  destination: string;
  files: { path: string; source: string; size: number; sha256: string }[];
  removed: string[];
}

interface VersionFile {
  path: string;
  bytes: Buffer;
}

function textFile(path: string, content: string): VersionFile {
  return { path, bytes: Buffer.from(content, 'utf8') };
}

/** Ссылка на Версию модели проекта раскладки 5: проект, версия прото и сумма
 *  манифеста — модель ссылка не называет: Версия модели одна на проект. */
interface Reference {
  project: string;
  version: string;
  sha256: string;
}

/** Запись манифеста модели: путь от корня бакета, сумма и размер. */
interface ManifestEntry {
  path: string;
  sha256: string;
  size: number;
}

/** Манифест комплекта — его собирает мост при доставке. */
interface KitManifestJson {
  origin: string;
  files: ManifestEntry[];
  applyCommands: unknown[];
  consumerParameters: unknown[];
}

/** Описание упаковки kit.json: файлы упаковки, команды наката и параметры потребителя. */
interface PackagingDescriptionJson {
  files: ManifestEntry[];
  applyCommands: unknown[];
  consumerParameters: unknown[];
}

/** Кейс моста: модель achievement-case проекта experience. */
const CASE = { project: 'experience', model: 'achievement-case' } as const;

/** Сумма описания упаковки макета — каталог kit/<сумма>/ вне адреса модели. */
const PACKAGING_SHA = 'f'.repeat(64);

/** Команды наката и параметры потребителя макета: описание упаковки
 *  передаёт их манифесту комплекта. */
const MOCK_APPLY_COMMANDS = [{ target: 'postgresql', command: 'liquibase update --changelog-file=changelogs/root-changelog.xml' }];
const MOCK_CONSUMER_PARAMETERS = [{ name: 'KIT_PG_HOST', description: 'хост PostgreSQL', required: true }];

/** Модуль модели макета — с обязательными частями: файл модели по адресу
 *  пространства имён — proto/<проект>/<модель>/v1/<модель>.proto. */
function namespaceModelFiles(project: string, model: string): VersionFile[] {
  const segment = (value: string) => value.replace(/-/g, '_');
  return [
    textFile('model/buf.yaml', 'version: v2\n'),
    textFile(`model/proto/${segment(project)}/${segment(model)}/v1/${segment(model)}.proto`, 'syntax = "proto3";\n'),
  ];
}

/** Данные наката комплекта макета — с обязательными частями: корневой
 *  changelog и Index JSON. */
function mockKitFiles(): VersionFile[] {
  return [textFile('kit/changelogs/root-changelog.xml', '<root/>\n'), textFile('kit/opensearch/order.json', '{}\n')];
}

/** Changeset комплекта макета — в S3 ложится в дерево Liquibase. */
function mockChangesetFile(): VersionFile {
  return textFile('kit/changelogs/objects/types/Version20261216000000_create_type_role.sql', '-- тип\n');
}

/** Файлы упаковки макета: инструкция, сценарий наката и драйвер — двоичным. */
const MOCK_JAR = Buffer.from([0xca, 0xfe, 0xba, 0xbe]);
const MOCK_README = textFile('kit/README.md', '# Комплект Данных наката\n');
const MOCK_APPLY = textFile('kit/apply.sh', '#!/usr/bin/env bash\n');
function mockPackagingFiles(): VersionFile[] {
  return [MOCK_README, MOCK_APPLY, { path: 'kit/liquibase_libs/driver.jar', bytes: MOCK_JAR }];
}

/** Полный материал кейса: модуль, Данные наката и упаковка. */
function caseFiles(): VersionFile[] {
  return [...namespaceModelFiles(CASE.project, CASE.model), ...mockKitFiles(), ...mockPackagingFiles()];
}

interface S3Request {
  readonly method: string;
  readonly url: string;
  readonly authorization: string;
}

interface S3Mock {
  readonly port: number;
  readonly objects: Map<string, Buffer>;
  readonly requests: S3Request[];
  readonly violations: string[];
  readonly close: () => Promise<void>;
}

/** Макет S3 на node:http: объекты в памяти по полному пути /<бакет>/<ключ>;
 *  каждая подпись сверяется с подписью операции «Версионирование». */
async function startS3Mock(options: { readonly deny?: boolean } = {}): Promise<S3Mock> {
  const objects = new Map<string, Buffer>();
  const requests: S3Request[] = [];
  const violations: string[] = [];
  let port = 0;
  const mock = createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      const url = req.url ?? '/';
      const authorization = String(req.headers.authorization ?? '');
      requests.push({ method: req.method ?? '', url, authorization });
      const expected = signS3Request({
        method: 'GET',
        host: `127.0.0.1:${port}`,
        path: url,
        payload: new Uint8Array(0),
        amzDate: String(req.headers['x-amz-date'] ?? ''),
        credentials: { accessKey: S3_ACCESS_KEY, secretKey: S3_SECRET_KEY, region: 'us-east-1', service: 's3' },
      });
      if (authorization !== expected.Authorization) {
        violations.push(`подпись не совпала с операцией «Версионирование»: ${url}`);
      }
      if (req.headers['x-amz-content-sha256'] !== EMPTY_SHA256) {
        violations.push(`сумма пустого тела не сошлась: ${url}`);
      }
      if (req.method !== 'GET') {
        violations.push(`метод не GET: ${String(req.method)} ${url}`);
      }
      if (options.deny === true) {
        res.writeHead(403, { 'content-type': 'application/xml' });
        res.end('<Error><Code>AccessDenied</Code></Error>');
        return;
      }
      const object = objects.get(url);
      if (object === undefined) {
        res.writeHead(404, { 'content-type': 'application/xml' });
        res.end('<Error><Code>NoSuchKey</Code></Error>');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': object.length });
      res.end(object);
    });
  });
  port = await new Promise<number>((resolve, reject) => {
    mock.once('error', reject);
    mock.listen(0, '127.0.0.1', () => {
      const address = mock.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('макет S3 не поднялся'));
        return;
      }
      resolve(address.port);
    });
  });
  return { port, objects, requests, violations, close: () => new Promise<void>((resolve) => mock.close(() => resolve())) };
}

/** Прямое правило раскладки приспособления — ключ от корня бакета по пути
 *  файла в материале: та же раскладка, что пишет операция «Версионирование».
 *  Своя копия правила: посев макета не зависит от кода операции. */
function storageKeyOf(project: string, path: string): string {
  const root = `models/${project}`;
  if (path.startsWith('model/')) {
    return `${root}/model/${path.slice('model/'.length)}`;
  }
  if (path.startsWith('kit/changelogs/')) {
    return `${root}/apply-data/liquibase/changelogs/${path.slice('kit/changelogs/'.length)}`;
  }
  if (path.startsWith('kit/opensearch-mapping/')) {
    return `${root}/apply-data/opensearch/v1/mapping/${path.slice('kit/opensearch-mapping/'.length)}`;
  }
  if (path.startsWith('kit/opensearch/')) {
    return `${root}/apply-data/opensearch/v1/${path.slice('kit/opensearch/'.length)}`;
  }
  if (path === 'kit/README.md' || path === 'kit/apply.sh' || path.startsWith('kit/liquibase_libs/')) {
    return `kit/${PACKAGING_SHA}/${path.slice('kit/'.length)}`;
  }
  throw new Error(`путь вне раскладки 5: ${path}`);
}

/** Запись файла материала в манифесте: путь от корня бакета, сумма и размер. */
function entryOf(project: string, file: VersionFile): ManifestEntry {
  return { path: storageKeyOf(project, file.path), sha256: sha256(file.bytes), size: file.bytes.length };
}

/** Описание упаковки kit.json по файлам упаковки. */
function packagingDescription(files: readonly VersionFile[]): PackagingDescriptionJson {
  return {
    files: files.map((file) => ({ path: file.path.slice('kit/'.length), sha256: sha256(file.bytes), size: file.bytes.length })),
    applyCommands: MOCK_APPLY_COMMANDS,
    consumerParameters: MOCK_CONSUMER_PARAMETERS,
  };
}

/** Объекты упаковки — ключи от корня бакета, как их записывает подготовка
 *  бакета: файлы под суммой описания, описание kit.json их перечисляет. */
function packagingObjects(files: readonly VersionFile[], description: PackagingDescriptionJson = packagingDescription(files)): Map<string, Buffer> {
  const objects = new Map<string, Buffer>([[`kit/${PACKAGING_SHA}/kit.json`, Buffer.from(`${JSON.stringify(description, null, 2)}\n`, 'utf8')]]);
  for (const file of files) {
    objects.set(`kit/${PACKAGING_SHA}/${file.path.slice('kit/'.length)}`, file.bytes);
  }
  return objects;
}

/** Посев упаковки в макет — объекты под путями /<бакет>/<ключ>. */
function seedPackaging(mock: S3Mock, files: readonly VersionFile[], description?: PackagingDescriptionJson): void {
  for (const [key, bytes] of packagingObjects(files, description)) {
    mock.objects.set(`/forge/${key}`, bytes);
  }
}

/** Запись манифеста в макет руками — приспособление отказов; возвращает
 *  ссылку на записанный манифест. */
function writeManifest(mock: S3Mock, project: string, manifest: Record<string, unknown>): Reference {
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  mock.objects.set(`/forge/models/${project}/manifest.json`, manifestBytes);
  return { project, version: 'v1', sha256: sha256(manifestBytes) };
}

/** Публикация Версии модели проекта в макет — как её записывает операция
 *  «Версионирование» раскладкой 5: каждый файл — по пути от корня бакета,
 *  манифест — последним в корень адреса models/<проект>/. layout null —
 *  манифест без поля раскладки. */
function publishVersion(
  mock: S3Mock,
  project: string,
  files: readonly VersionFile[],
  layout: number | null = 5,
): Reference {
  for (const file of files) {
    mock.objects.set(`/forge/${storageKeyOf(project, file.path)}`, file.bytes);
  }
  return writeManifest(mock, project, {
    project,
    version: 'v1',
    ...(layout === null ? {} : { layout }),
    files: files.map((file) => entryOf(project, file)),
  });
}

/** Манифест проекта из макета — прочитанный и разобранный. */
function manifestOf(mock: S3Mock, project: string): { files: ManifestEntry[] } & Record<string, unknown> {
  return JSON.parse(mock.objects.get(`/forge/models/${project}/manifest.json`)?.toString('utf8') ?? '{}') as {
    files: ManifestEntry[];
  } & Record<string, unknown>;
}

function byPath(a: ManifestEntry, b: ManifestEntry): number {
  return a.path < b.path ? -1 : 1;
}

/** Доставка Версии модели проекта кейса в каталог models/<проект> рабочего
 *  каталога. */
function deliverCase(mock: S3Mock, reference: Reference, workspace: string, extra: readonly string[] = []): Promise<RunResult> {
  return deliverBridge({ reference, destination: `models/${reference.project}` }, workspace, s3Env(mock.port), extra);
}

test('Комплект скачан: манифест и каждый файл — по пути манифеста, двоичный драйвер восстановлен, код 0', async () => {
  const mock = await startS3Mock();
  const files = caseFiles();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, files);
  const workspace = makeWorkspace('mock');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout) as DeliverySummary;
    assert.equal(summary.destination, 'models/experience');
    assert.deepEqual(summary.removed, []);
    assert.equal(summary.files.length, files.length + 1, 'файлы манифеста и манифест комплекта');

    const root = join(workspace, 'models/experience');
    assert.deepEqual(await listFiles(root), [
      '.forge-delivery.json',
      'kit/README.md',
      'kit/apply.sh',
      'kit/changelogs/root-changelog.xml',
      'kit/liquibase_libs/driver.jar',
      'kit/manifest.json',
      'kit/opensearch/order.json',
      'model/buf.yaml',
      'model/proto/experience/achievement_case/v1/achievement_case.proto',
    ]);
    // Каждый файл читается по пути записи от корня бакета — второго имени у
    // файла нет; манифест — из корня адреса модели, один раз.
    for (const file of files) {
      const url = `/forge/${storageKeyOf(CASE.project, file.path)}`;
      assert.equal(mock.requests.filter((request) => request.url === url).length, 1, `один запрос: ${file.path}`);
    }
    assert.equal(
      mock.requests.filter((request) => request.url === '/forge/models/experience/manifest.json').length,
      1,
      'манифест прочитан один раз',
    );
    assert.ok((await readFile(join(root, 'kit/liquibase_libs/driver.jar'))).equals(MOCK_JAR), 'двоичный файл — теми же байтами');
    assert.ok((await stat(join(root, 'kit/apply.sh'))).mode & 0o111, 'apply.sh исполняемый');
    for (const file of summary.files) {
      assert.equal(sha256(await readFile(join(root, file.path))), file.sha256, file.path);
    }
    const record = JSON.parse(await readFile(join(root, '.forge-delivery.json'), 'utf8')) as { reference: Reference };
    assert.deepEqual(record.reference, reference, 'запись доставки называет ссылку');
    assert.deepEqual(mock.violations, [], 'заголовки запросов подписаны как у операции «Версионирование»');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Правило раскладки: модуль — в model/, дерево Liquibase — в kit/changelogs/, индексы — в kit/opensearch/ и kit/opensearch-mapping/', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const mapping = textFile('kit/opensearch-mapping/order.json', '{"properties":{"note":{}}}\n');
  const changeset = mockChangesetFile();
  const reference = publishVersion(mock, CASE.project, [...caseFiles(), changeset, mapping]);
  const workspace = makeWorkspace('rule');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 0, result.stderr);
    const root = join(workspace, 'models/experience');
    const delivered = await listFiles(root);
    for (const path of [
      'model/buf.yaml',
      'model/proto/experience/achievement_case/v1/achievement_case.proto',
      'kit/changelogs/root-changelog.xml',
      changeset.path,
      'kit/opensearch/order.json',
      mapping.path,
    ]) {
      assert.ok(delivered.includes(path), path);
    }
    assert.ok((await readFile(join(root, mapping.path))).equals(mapping.bytes), 'дополнение mapping — теми же байтами');
    assert.equal(delivered.includes('kit/kit.json'), false, 'описание упаковки в комплект не пишется');
    assert.deepEqual(mock.violations, [], 'подписи запросов — как у операции «Версионирование»');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Манифест комплекта собран: файлы с суммами манифеста модели, команды и параметры — из kit.json, происхождение — из ссылки', async () => {
  const mock = await startS3Mock();
  const files = caseFiles();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, files);
  const workspace = makeWorkspace('kit-manifest');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 0, result.stderr);
    const manifest = JSON.parse(await readFile(join(workspace, 'models/experience/kit/manifest.json'), 'utf8')) as KitManifestJson;

    // Каждый файл комплекта — путь по правилу раскладки, сумма и размер из
    // манифеста модели; себя манифест не перечисляет.
    const expected = files
      .filter((file) => file.path.startsWith('kit/'))
      .map((file) => ({ path: file.path.slice('kit/'.length), sha256: sha256(file.bytes), size: file.bytes.length }));
    assert.deepEqual([...manifest.files].sort(byPath), [...expected].sort(byPath));
    assert.deepEqual(manifest.applyCommands, MOCK_APPLY_COMMANDS, 'команды наката — из описания упаковки');
    assert.deepEqual(manifest.consumerParameters, MOCK_CONSUMER_PARAMETERS, 'параметры потребителя — из описания упаковки');
    assert.equal(
      manifest.origin,
      `models/${CASE.project}@${reference.sha256}`,
      'происхождение — адрес модели и сумма манифеста из ссылки',
    );

    // Файла манифеста комплекта в S3 нет и мост его не читал; описание
    // упаковки прочитано один раз.
    assert.equal(mock.requests.some((request) => request.url.includes('kit-manifest') || request.url.endsWith('kit/manifest.json')), false);
    assert.equal(mock.requests.filter((request) => request.url === `/forge/kit/${PACKAGING_SHA}/kit.json`).length, 1);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Файл из области истории: changeset читается из apply-data/liquibase/changelogs/objects/ и пишется в kit/changelogs/objects/', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const changeset = mockChangesetFile();
  const reference = publishVersion(mock, CASE.project, [...caseFiles(), changeset]);
  const workspace = makeWorkspace('history');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 0, result.stderr);
    const key = '/forge/models/experience/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql';
    assert.equal(mock.requests.filter((request) => request.url === key).length, 1, 'changeset запрошен из дерева Liquibase по пути манифеста');
    assert.equal(
      mock.requests.some((request) => /\/model\/\d+\/|\/versions\/|\/apply-data\/changelogs\//.test(request.url)),
      false,
      'по путям прежних раскладок запросов не было',
    );
    const delivered = await readFile(join(workspace, 'models/experience', changeset.path));
    assert.ok(delivered.equals(changeset.bytes), 'байты changeset — из дерева Liquibase');
    assert.equal(sha256(delivered), sha256(changeset.bytes), 'сумма равна манифесту');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Файл из области упаковки: инструкция, сценарий и драйвер — из kit/<сумма>/, сумма равна манифесту', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('packaging');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 0, result.stderr);
    for (const name of ['README.md', 'apply.sh', 'liquibase_libs/driver.jar']) {
      assert.equal(mock.requests.filter((request) => request.url === `/forge/kit/${PACKAGING_SHA}/${name}`).length, 1, name);
    }
    const root = join(workspace, 'models/experience');
    assert.equal(await readFile(join(root, 'kit/README.md'), 'utf8'), MOCK_README.bytes.toString('utf8'), 'инструкция — из каталога упаковки');
    assert.ok((await readFile(join(root, 'kit/liquibase_libs/driver.jar'))).equals(MOCK_JAR), 'драйвер — из каталога упаковки');
    assert.ok((await stat(join(root, 'kit/apply.sh'))).mode & 0o111, 'apply.sh исполняемый');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Версия прежней раскладки: ссылка с моделью, номером Версии модели и ссылка без проекта — код 4 до чтения S3', async () => {
  const mock = await startS3Mock();
  const workspace = makeWorkspace('former');
  try {
    const former = [
      { project: 'experience', model: 'achievement-case', version: 'v1', sha256: 'a'.repeat(64) },
      { project: 'experience', model: 'achievement-case', version: 2, sha256: 'a'.repeat(64) },
      { model: 'achievement-case', version: 'v1', sha256: 'a'.repeat(64) },
    ];
    for (const reference of former) {
      const result = await deliverBridge({ reference, destination: 'models/experience' }, workspace, s3Env(mock.port));
      assert.equal(result.code, 4, JSON.stringify(reference));
      assert.match(result.stderr, /ссылка — прежней раскладки/);
      assert.match(result.stderr, /обновите Рабочий процесс скриптом установки/);
    }
    assert.deepEqual(mock.requests, [], 'ссылка отвергнута до чтения S3');
    assert.deepEqual(await listFiles(workspace), [], 'назначение не создано');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Неподдерживаемая раскладка: манифест раскладки 4 и манифест без поля — код 4 до записи, файлы не скачивались', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const workspace = makeWorkspace('layout-other');
  try {
    const cases: [number | null, string][] = [
      [4, 'раскладку 4'],
      [null, 'раскладку без номера'],
    ];
    for (const [layout, named] of cases) {
      const reference = publishVersion(mock, CASE.project, caseFiles(), layout);
      const result = await deliverCase(mock, reference, workspace);
      assert.equal(result.code, 4, String(layout));
      assert.match(result.stderr, new RegExp(`манифест проекта называет ${named} — мост её не поддерживает`));
      assert.match(result.stderr, /обновите Рабочий процесс скриптом установки/);
    }
    assert.equal(
      mock.requests.filter((request) => request.method === 'GET' && !request.url.endsWith('/manifest.json')).length,
      0,
      'файлы не скачивались',
    );
    assert.equal(existsSync(join(workspace, 'models')), false, 'назначение не создано');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver по умолчаниям координат: порт MINIO_PORT, бакет forge, регион us-east-1', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('defaults');
  try {
    const env = s3Env(mock.port, {
      FORGE_S3_ENDPOINT: undefined,
      FORGE_S3_BUCKET: undefined,
      FORGE_S3_REGION: undefined,
      MINIO_PORT: String(mock.port),
    });
    const result = await deliverBridge({ reference, destination: 'models/experience' }, workspace, env);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(mock.violations, [], 'подпись по умолчанию региона сошлась');
    assert.equal(existsSync(join(workspace, 'models/experience/kit/apply.sh')), true);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: учебный проект опубликован в S3 — комплект равен экспорту, манифест комплекта — по перечню экспорта', async () => {
  const mock = await startS3Mock();
  const workspace = makeWorkspace('full');
  const exported = mkdtempSync(join(forgeRoot, '.tmp/forge-bridge-export-'));
  try {
    const kitRun = await runScript(applyCli, [supportProject, 'export', '--dest', exported], process.env, forgeRoot);
    assert.equal(kitRun.code, 0, kitRun.stderr);
    const kit = await readTree(exported);
    const exportManifest = JSON.parse(await readFile(join(exported, 'manifest.json'), 'utf8')) as KitManifestJson;
    const module = (await readTree(join(forgeRoot, supportProject)))
      .filter((file) => file.path === 'buf.yaml' || file.path.startsWith('proto/') || file.path.startsWith('vendor/'))
      .map((file) => ({ path: `model/${file.path}`, bytes: file.bytes }));
    // Учебный проект — модель example проекта experience: файл модели по адресу пространства имён.
    const project = 'experience';
    const model = 'example';
    const packaging = kit
      .filter((file) => file.path === 'README.md' || file.path === 'apply.sh' || file.path.startsWith('liquibase_libs/'))
      .map((file) => ({ path: `kit/${file.path}`, bytes: file.bytes }));
    for (const [key, bytes] of packagingObjects(packaging, {
      files: packaging.map((file) => ({ path: file.path.slice('kit/'.length), sha256: sha256(file.bytes), size: file.bytes.length })),
      applyCommands: exportManifest.applyCommands,
      consumerParameters: exportManifest.consumerParameters,
    })) {
      mock.objects.set(`/forge/${key}`, bytes);
    }
    const reference = publishVersion(
      mock,
      project,
      [...module, ...kit.filter((file) => file.path !== 'manifest.json').map((file) => ({ path: `kit/${file.path}`, bytes: file.bytes }))],
    );

    const result = await deliverBridge({ reference, destination: 'models/experience' }, workspace, s3Env(mock.port));
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout) as DeliverySummary;
    assert.equal(summary.destination, 'models/experience');
    assert.deepEqual(summary.removed, []);
    const root = join(workspace, 'models/experience');

    const kitRoot = join(root, 'kit');
    assert.deepEqual(await listFiles(kitRoot), await listFiles(exported));
    for (const file of kit.filter((item) => item.path !== 'manifest.json')) {
      assert.ok((await readFile(join(kitRoot, file.path))).equals(file.bytes), file.path);
    }
    // Манифест комплекта собирает мост из манифеста модели: перечень равен
    // экспорту, команды и параметры — те же, происхождение — адрес модели и
    // сумма манифеста из ссылки.
    const deliveredManifest = JSON.parse(await readFile(join(kitRoot, 'manifest.json'), 'utf8')) as KitManifestJson;
    assert.deepEqual([...deliveredManifest.files].sort(byPath), [...exportManifest.files].sort(byPath));
    assert.deepEqual(deliveredManifest.applyCommands, exportManifest.applyCommands);
    assert.deepEqual(deliveredManifest.consumerParameters, exportManifest.consumerParameters);
    assert.equal(deliveredManifest.origin, `models/${project}@${reference.sha256}`);
    assert.ok((await stat(join(kitRoot, 'apply.sh'))).mode & 0o111, 'apply.sh исполняемый');
    for (const file of module) {
      assert.ok((await readFile(join(root, file.path))).equals(file.bytes), file.path);
    }
    for (const file of summary.files) {
      assert.equal(sha256(await readFile(join(root, file.path))), file.sha256, file.path);
    }
    const record = JSON.parse(await readFile(join(root, '.forge-delivery.json'), 'utf8')) as { reference: Reference };
    assert.deepEqual(record.reference, reference);
    assert.deepEqual(mock.violations, [], 'подписи запросов — как у операции «Версионирование»');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(exported, { recursive: true, force: true });
  }
});

test('deliver: сумма манифеста разошлась со ссылкой — код 4, ничего не записано', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('badsum');
  try {
    const result = await deliverBridge(
      { reference: { ...reference, sha256: '0'.repeat(64) }, destination: 'models/experience' },
      workspace,
      s3Env(mock.port),
    );
    assert.equal(result.code, 4);
    assert.match(result.stderr, /сумма манифеста проекта разошлась со ссылкой/);
    assert.deepEqual(
      mock.requests.map((request) => request.url),
      ['/forge/models/experience/manifest.json'],
      'прочитан только манифест',
    );
    assert.equal(existsSync(join(workspace, 'models')), false, 'назначение не создано');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: Версия модели проекта не опубликована — код 4, ничего не записано', async () => {
  const mock = await startS3Mock();
  const workspace = makeWorkspace('notpublished');
  try {
    const reference = { project: 'unpublished', version: 'v1', sha256: 'a'.repeat(64) };
    const result = await deliverBridge({ reference, destination: 'models/unpublished' }, workspace, s3Env(mock.port));
    assert.equal(result.code, 4);
    assert.match(result.stderr, /Версия модели проекта unpublished не опубликована: манифеста в корне адреса models\/unpublished нет/);
    assert.equal(existsSync(join(workspace, 'models')), false);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: манифест называет другой проект или версию — код 4', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const published = publishVersion(mock, CASE.project, caseFiles());
  const alien = mock.objects.get('/forge/models/experience/manifest.json');
  assert.notEqual(alien, undefined);
  mock.objects.set('/forge/models/other/manifest.json', alien!);
  const workspace = makeWorkspace('alien');
  try {
    const others: Reference[] = [
      { ...published, project: 'other' },
      { ...published, version: 'v2' },
    ];
    for (const reference of others) {
      const result = await deliverBridge({ reference, destination: `models/${reference.project}` }, workspace, s3Env(mock.port));
      assert.equal(result.code, 4, JSON.stringify(reference));
      assert.match(result.stderr, /манифест проекта называет другой проект или версию/);
      assert.equal(existsSync(join(workspace, 'models')), false);
    }
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: файл Версии модели не сходится с манифестом или его нет в S3 — код 4 до записи', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  mock.objects.set(`/forge/kit/${PACKAGING_SHA}/README.md`, Buffer.from('другое содержимое\n', 'utf8'));
  mock.objects.delete('/forge/models/experience/apply-data/opensearch/v1/order.json');
  const workspace = makeWorkspace('corrupt');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 4);
    assert.match(
      result.stderr,
      new RegExp(`файл Версии модели не сходится с манифестом: ${escapeRegExp(`kit/${PACKAGING_SHA}/README.md`)}`),
    );
    assert.match(
      result.stderr,
      /файла Версии модели нет в S3: models\/experience\/apply-data\/opensearch\/v1\/order\.json/,
    );
    assert.equal(existsSync(join(workspace, 'models')), false);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: неполный комплект — код 4 с именами отсутствующего, до записи', async () => {
  const mock = await startS3Mock();
  // Нет buf.yaml и файла модели, сценария наката, Index JSON и драйвера.
  const files = [textFile('kit/changelogs/root-changelog.xml', '<root/>\n'), MOCK_README];
  seedPackaging(mock, [MOCK_README]);
  const reference = publishVersion(mock, CASE.project, files);
  const workspace = makeWorkspace('partial');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 4);
    for (const missing of [
      'модель: нет buf.yaml',
      'модель: нет proto-файла в пространстве имён проекта model/proto/experience/',
      'комплект: нет apply.sh',
      'комплект: нет Index JSON в opensearch/',
      'комплект: нет пакетов драйвера в liquibase_libs/',
    ]) {
      assert.ok(result.stderr.includes(missing), `${missing}\n${result.stderr}`);
    }
    assert.equal(existsSync(join(workspace, 'models')), false);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: путь вне правила раскладки и путь через файл — код 4 до записи', async () => {
  const mock = await startS3Mock();
  const workspace = makeWorkspace('outside');
  try {
    publishVersion(mock, CASE.project, caseFiles());
    const manifest = manifestOf(mock, CASE.project);
    // Запись прежней раскладки — черновик в changes/ — и файл внутри файла модуля.
    const draft = 'models/experience/changes/draft-1/files.json';
    const draftBytes = Buffer.from('{}\n', 'utf8');
    const insideBytes = Buffer.from('x', 'utf8');
    mock.objects.set(`/forge/${draft}`, draftBytes);
    const insideFile = 'models/experience/model/buf.yaml/x';
    mock.objects.set(`/forge/${insideFile}`, insideBytes);
    const reference = writeManifest(mock, CASE.project, {
      ...manifest,
      files: [
        ...manifest.files,
        { path: draft, sha256: sha256(draftBytes), size: draftBytes.length },
        { path: insideFile, sha256: sha256(insideBytes), size: insideBytes.length },
      ],
    });
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 4);
    assert.ok(result.stderr.includes(`манифест проекта: путь вне правила раскладки: ${draft}`), result.stderr);
    assert.ok(result.stderr.includes('файл комплекта — каталог другого файла: model/buf.yaml'), result.stderr);
    assert.equal(existsSync(join(workspace, 'models')), false, 'назначение не создано');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: упаковка разошлась с описанием kit.json — код 4 до записи', async () => {
  const mock = await startS3Mock();
  const workspace = makeWorkspace('packaging-mismatch');
  const otherSum = 'e'.repeat(64);
  const steps: [string, () => Reference][] = [
    [
      'комплект: файла упаковки нет в манифесте: apply.sh',
      () => publishVersion(mock, CASE.project, caseFiles().filter((file) => file.path !== MOCK_APPLY.path)),
    ],
    [
      'комплект: файл упаковки не назван в описании kit.json: apply.sh',
      () => {
        seedPackaging(mock, mockPackagingFiles(), { ...packagingDescription([MOCK_README]) });
        return publishVersion(mock, CASE.project, caseFiles());
      },
    ],
    [
      'комплект: файл упаковки разошёлся с описанием kit.json: README.md',
      () => {
        const description = packagingDescription(mockPackagingFiles());
        description.files = description.files.map((entry) => (entry.path === 'README.md' ? { ...entry, sha256: '0'.repeat(64) } : entry));
        seedPackaging(mock, mockPackagingFiles(), description);
        return publishVersion(mock, CASE.project, caseFiles());
      },
    ],
    [
      `комплект: нет описания упаковки kit/${PACKAGING_SHA}/kit.json`,
      () => {
        const reference = publishVersion(mock, CASE.project, caseFiles());
        mock.objects.delete(`/forge/kit/${PACKAGING_SHA}/kit.json`);
        return reference;
      },
    ],
    [
      'комплект: упаковка названа не одной суммой описания kit/<сумма>/<файл>',
      () => {
        publishVersion(mock, CASE.project, caseFiles());
        const manifest = manifestOf(mock, CASE.project);
        mock.objects.set(`/forge/kit/${otherSum}/apply.sh`, MOCK_APPLY.bytes);
        return writeManifest(mock, CASE.project, {
          ...manifest,
          files: manifest.files.map((entry) =>
            entry.path === `kit/${PACKAGING_SHA}/apply.sh` ? { ...entry, path: `kit/${otherSum}/apply.sh` } : entry,
          ),
        });
      },
    ],
    [
      'комплект: манифест не перечисляет упаковку kit/<сумма>/<файл>',
      () => {
        publishVersion(mock, CASE.project, caseFiles());
        const manifest = manifestOf(mock, CASE.project);
        return writeManifest(mock, CASE.project, {
          ...manifest,
          files: manifest.files.filter((entry) => !entry.path.startsWith('kit/')),
        });
      },
    ],
  ];
  try {
    seedPackaging(mock, mockPackagingFiles());
    for (const [problem, setup] of steps) {
      const result = await deliverCase(mock, setup(), workspace);
      assert.equal(result.code, 4, problem);
      assert.ok(result.stderr.includes(problem), `${problem}\n${result.stderr}`);
      assert.equal(existsSync(join(workspace, 'models')), false, problem);
    }
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver повторно: файл прежней доставки исчезнувший из комплекта удалён, прочие файлы не тронуты', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('repeat');
  try {
    const first = await deliverCase(mock, reference, workspace);
    assert.equal(first.code, 0, first.stderr);
    const root = join(workspace, 'models/experience');

    // Прежняя доставка записала файл, которого в новой Версии модели нет; рядом — чужой файл вне model/ и kit/.
    const stale = 'kit/liquibase_libs/old/nested.jar';
    mkdirSync(join(root, 'kit/liquibase_libs/old'));
    writeFileSync(join(root, stale), 'старый пакет');
    writeFileSync(join(root, 'NOTES.md'), 'заметка потребителя');
    const recordPath = join(root, '.forge-delivery.json');
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as { files: unknown[] };
    writeFileSync(recordPath, JSON.stringify({ ...record, files: [...record.files, { path: stale, sha256: 'x', size: 1 }] }));

    const second = await deliverCase(mock, reference, workspace);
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
    const third = await deliverCase(mock, reference, workspace);
    assert.equal(third.code, 0, third.stderr);
    assert.equal(existsSync(recordPath), true, 'запись доставки восстановлена');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Посторонний файл: файлы в назначении, которых доставка не писала, — код 4 до записи, ни один файл не изменён', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('foreign');
  try {
    const root = join(workspace, 'models/experience');
    mkdirSync(join(root, 'kit'), { recursive: true });
    writeFileSync(join(root, 'kit/notes.txt'), 'заметка потребителя');
    // Файл по пути комплекта с чужим содержимым доставка переписала бы — тоже посторонний.
    writeFileSync(join(root, 'kit/README.md'), 'своя инструкция');
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /kit\/notes\.txt — не из комплекта и не записан доставкой/);
    assert.match(result.stderr, /kit\/README\.md — не записан доставкой, а содержимое отличается от доставляемого/);
    assert.equal(await readFile(join(root, 'kit/notes.txt'), 'utf8'), 'заметка потребителя');
    assert.equal(await readFile(join(root, 'kit/README.md'), 'utf8'), 'своя инструкция');
    assert.equal(existsSync(join(root, 'model')), false, 'модель не записана');
    assert.equal(existsSync(join(root, '.forge-delivery.json')), false, 'запись доставки не создана');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: назначение — корень модуля buf — код 4 до записи', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('module-root');
  try {
    mkdirSync(join(workspace, 'models/experience'), { recursive: true });
    writeFileSync(join(workspace, 'models/experience/buf.yaml'), 'version: v2\n');
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /корень модуля buf/);
    assert.deepEqual(await listFiles(join(workspace, 'models/experience')), ['buf.yaml'], 'в назначении остался только прежний buf.yaml');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: запись не удалась посреди набора — код 2, файлы доставки убраны', { skip: process.getuid?.() === 0 }, async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('locked');
  // Каталог для Index JSON записан заранее и закрыт на запись: модель и changelog
  // записываются, Index JSON — нет.
  const locked = join(workspace, 'models/experience/kit/opensearch');
  mkdirSync(locked, { recursive: true });
  chmodSync(locked, 0o500);
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /не удалось записать kit\/opensearch\/order\.json/);
    assert.deepEqual(await listFiles(join(workspace, 'models/experience')), [], 'наполовину записанного набора не осталось');
  } finally {
    chmodSync(locked, 0o700);
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: ключи доступа к S3 не заданы — код 3, к S3 обращения не было', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('nokeys');
  try {
    for (const name of ['FORGE_S3_ACCESS_KEY', 'FORGE_S3_SECRET_KEY']) {
      const result = await deliverBridge({ reference, destination: 'models/experience' }, workspace, s3Env(mock.port, { [name]: undefined }));
      assert.equal(result.code, 3, name);
      assert.match(result.stderr, new RegExp(name));
    }
    assert.equal(mock.requests.length, 0, 'к S3 обращения не было');
    assert.deepEqual(await listFiles(workspace), [], 'назначение не создано');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('Доступ не выдан: S3 отказал — код 3, stderr называет причину, ничего не записано', async () => {
  const mock = await startS3Mock({ deny: true });
  const reference = { project: CASE.project, version: 'v1', sha256: '0'.repeat(64) };
  const workspace = makeWorkspace('denied');
  try {
    const result = await deliverCase(mock, reference, workspace);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /S3 отказал в доступе/);
    assert.match(result.stderr, /доступ выдаёт администратор/);
    assert.ok(mock.requests.length > 0, 'макет видел запрос');
    assert.deepEqual(await listFiles(workspace), [], 'назначение не создано');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: S3 недоступен — код 3 с причиной', async () => {
  const port = await freePort();
  const workspace = makeWorkspace('unreachable');
  try {
    const result = await deliverBridge(
      { reference: { project: CASE.project, version: 'v1', sha256: '0'.repeat(64) }, destination: 'models/experience' },
      workspace,
      s3Env(port),
    );
    assert.equal(result.code, 3);
    assert.match(result.stderr, /S3 недоступен/);
    assert.deepEqual(await listFiles(workspace), []);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: к серверу MCP обращения не было — доставка прошла на закрытом порту сервера', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('nomcp');
  const port = await freePort();
  try {
    // Токен не задан, адрес сервера закрыт — доставка читает только S3.
    const result = await deliverCase(mock, reference, workspace, ['--http', `127.0.0.1:${port}`]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(existsSync(join(workspace, 'models/experience/kit/apply.sh')), true, 'комплект доставлен');
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('deliver: аргументы вне схемы и назначение вне рабочего каталога — код 3', async () => {
  const mock = await startS3Mock();
  seedPackaging(mock, mockPackagingFiles());
  const reference = publishVersion(mock, CASE.project, caseFiles());
  const workspace = makeWorkspace('args');
  try {
    for (const args of [
      { reference },
      { reference, destination: 'models/x', extra: 1 },
      { reference, destination: '..' },
      { reference, destination: 'models/../../x' },
      { reference: { ...reference, project: 'Bad' }, destination: 'models/x' },
      { reference: { ...reference, version: '' }, destination: 'models/x' },
      { reference: { ...reference, sha256: 'не сумма' }, destination: 'models/x' },
      'models/x',
    ]) {
      const result = await deliverBridge(args, workspace, s3Env(mock.port));
      assert.equal(result.code, 3, JSON.stringify(args));
      const named =
        result.stderr.includes('вызов:') || result.stderr.includes('каталог назначения') || result.stderr.includes('reference');
      assert.equal(named, true, result.stderr);
    }
    const raw = await runScript(bridgePath, ['deliver', '{не json}'], s3Env(mock.port), workspace);
    assert.equal(raw.code, 3);
    assert.match(raw.stderr, /JSON/);
    const missing = await runScript(bridgePath, ['deliver'], s3Env(mock.port), workspace);
    assert.equal(missing.code, 3);
    assert.match(missing.stderr, /вызов:/);
    assert.equal(mock.requests.length, 0, 'к S3 обращения не было: отказ до чтения');
    assert.deepEqual(await listFiles(workspace), []);
  } finally {
    await mock.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

// --- Соответствие моста домену: задача 5.2 изменения s3-layout-4 -----------------

/** Заглушка клиента S3 кейсов: объекты в памяти — публикация операции
 *  «Версионирование» пишет раскладку 5 настоящим кодом хранилища. */
class CaseS3 implements S3ObjectStore {
  readonly objects = new Map<string, Buffer>();

  async headBucket(): Promise<boolean> {
    return true;
  }

  async createBucket(): Promise<void> {}

  async getObject(key: string): Promise<Uint8Array | null> {
    return this.objects.get(key) ?? null;
  }

  async putObject(key: string, bytes: Uint8Array): Promise<void> {
    this.objects.set(key, Buffer.from(bytes));
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

function stored(file: VersionFile): StoredFile {
  return { path: file.path, bytes: file.bytes };
}

test('Соответствие моста домену: размещение файлов кейсов равно kitPathOf — новая модель, изменённая, с дополнениями mapping, две модели', async () => {
  const bridge = await importBridge();
  const { project } = CASE;
  const csRole = stored(mockChangesetFile());
  const csTable = stored(textFile('kit/changelogs/objects/tables/Version20261220000100_create_table_achievement.sql', '-- таблица\n'));
  const csUser = stored(textFile('kit/changelogs/objects/tables/Version20261221000000_create_table_user.sql', '-- пользователь\n'));
  const root = stored(textFile('kit/changelogs/root-changelog.xml', '<root/>\n'));
  const kitFiles = (index: string, mapping?: string, user?: boolean): StoredFile[] => [
    root,
    stored(textFile('kit/opensearch/achievement_case.json', index)),
    ...(user === true ? [stored(textFile('kit/opensearch/user.json', '{"u":1}\n'))] : []),
    ...(mapping === undefined ? [] : [stored(textFile('kit/opensearch-mapping/achievement_case.json', mapping))]),
  ];
  const packaging: VersionPackaging = {
    sha256: PACKAGING_SHA,
    entries: mockPackagingFiles().map((file) => ({ path: file.path, sha256: sha256(file.bytes), size: file.bytes.length })),
  };
  // Кейсы: новая модель; изменённая — второй changeset дописан, Index JSON
  // перезаписан; с дополнениями mapping — второе Изменение модели несёт
  // дополнение mapping существующего индекса; две модели — вторая модель
  // проекта публикуется в тот же адрес, модуль несёт пакеты обеих.
  const cases: { label: string; model: string; steps: { module: readonly StoredFile[]; history: readonly StoredFile[]; kit: readonly StoredFile[] }[] }[] = [
    { label: 'новая модель', model: 'new-case', steps: [{ module: namespaceModelFiles(project, 'new-case').map(stored), history: [csRole], kit: kitFiles('{"a":1}\n') }] },
    {
      label: 'изменённая модель',
      model: 'changed-case',
      steps: [
        { module: namespaceModelFiles(project, 'changed-case').map(stored), history: [csRole], kit: kitFiles('{"a":1}\n') },
        { module: namespaceModelFiles(project, 'changed-case').map(stored), history: [csRole, csTable], kit: kitFiles('{"a":2}\n') },
      ],
    },
    {
      label: 'с дополнениями mapping',
      model: 'mapping-case',
      steps: [
        { module: namespaceModelFiles(project, 'mapping-case').map(stored), history: [csRole], kit: kitFiles('{"a":1}\n') },
        { module: namespaceModelFiles(project, 'mapping-case').map(stored), history: [csRole], kit: kitFiles('{"a":1}\n', '{"properties":{"title":{}}}\n') },
      ],
    },
    {
      label: 'две модели проекта',
      model: 'achievement-case',
      steps: [
        { module: namespaceModelFiles(project, 'achievement-case').map(stored), history: [csRole], kit: kitFiles('{"a":1}\n') },
        {
          // Модуль проекта один: buf.yaml в одном экземпляре, пакеты обеих
          // моделей — рядом.
          module: [
            ...namespaceModelFiles(project, 'achievement-case'),
            ...namespaceModelFiles(project, 'user').filter((file) => file.path !== 'model/buf.yaml'),
          ].map(stored),
          history: [csRole, csUser],
          kit: kitFiles('{"a":1}\n', undefined, true),
        },
      ],
    },
  ];
  for (const item of cases) {
    const s3 = new CaseS3();
    for (const [key, bytes] of packagingObjects(mockPackagingFiles())) {
      s3.objects.set(key, bytes);
    }
    const storage = new S3ModelStorage(s3);
    const published: PublishedVersion[] = [];
    for (const step of item.steps) {
      published.push(await storage.publishVersion({ project, history: step.history, files: [...step.module, ...step.kit], packaging }));
    }
    const address = ModelAddress.from(project);

    // Каждая запись каждого манифеста проекта мост размещает туда же, куда
    // доменное правило; путь вне правила обе копии отвергают.
    for (const { manifest } of published) {
      assert.equal(manifest.layout, LAYOUT, item.label);
      for (const entry of manifest.files) {
        assert.equal(bridge.kitPathOf(project, entry.path), domainKitPathOf(address, entry.path), `${item.label}: ${entry.path}`);
      }
      const outside = `models/${project}/changes/draft-1/files.json`;
      assert.throws(() => bridge.kitPathOf(project, outside), /не входит в правило раскладки/);
      assert.throws(() => domainKitPathOf(address, outside), /не входит в правило раскладки/);
    }

    // Доставка последней Версии модели проекта: перечень доставленного равен
    // тому, что выводит доменное правило, плюс манифест комплекта.
    const mock = await startS3Mock();
    const workspace = makeWorkspace(`conformance-${item.label.replace(/[^a-z]+/g, '-')}`);
    try {
      for (const [key, bytes] of s3.objects) {
        mock.objects.set(`/forge/${key}`, bytes);
      }
      const last = published[published.length - 1];
      const reference = { project, version: 'v1', sha256: last.manifestSha256 };
      const result = await deliverBridge({ reference, destination: `models/${project}` }, workspace, s3Env(mock.port));
      assert.equal(result.code, 0, `${item.label}\n${result.stderr}`);
      const summary = JSON.parse(result.stdout) as DeliverySummary;
      const expected = [...last.manifest.files.map((entry) => domainKitPathOf(address, entry.path)), 'kit/manifest.json'];
      assert.deepEqual([...summary.files.map((file) => file.path)].sort(), [...expected].sort(), item.label);
      assert.deepEqual(mock.violations, [], item.label);
    } finally {
      await mock.close();
      rmSync(workspace, { recursive: true, force: true });
    }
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

test('в тексте тестов нет порта сервера по умолчанию', () => {
  const testText = readFileSync(join(import.meta.dirname, 'forge-bridge.test.ts'), 'utf8');
  assert.equal(testText.includes('87' + '65'), false);
});
