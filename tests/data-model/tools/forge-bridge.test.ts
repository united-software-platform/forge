// Задача 1.2 изменения model-change-v2-bridge: контракт текста моста Рабочего
// процесса. Умолчание адреса и имя переменной токена равны константам сетевого
// транспорта сервера; в тексте нет ни одного import и require, нет абсолютных
// путей и обращений к src/data-model. Самопроверка — на строках с import,
// абсолютным путём и src/data-model проверяющие функции находят нарушение.
//
// Задача 1.3: поведение моста. Паритет с мостом сервера на одноразовом сервере
// (свободный порт, тестовый токен) — равенство кода, stdout и stderr на шести
// вызовах; собственные отказы кодом 3 с причиной; копия файла моста в другом
// каталоге даёт тот же результат; макет сервера с выводом 2 МиБ — вывод доходит
// целиком. Ни один тест не обращается к порту сервера по умолчанию и к рабочему
// токену.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import {
  HTTP_DEFAULT_ADDRESS,
  HTTP_TOKEN_VARIABLE,
} from '../../../src/data-model/tools/infrastructure/mcp/serve.ts';

const bridgePath = join(import.meta.dirname, '../../../.zcode/workflows/forge-bridge.mjs');
const bridgeText = readFileSync(bridgePath, 'utf8');
const cli = join(import.meta.dirname, '../../../src/data-model/tools/cli.ts');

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

/** Подключение модуля — слово import или require по границе слова. */
function findModuleImports(text: string): string[] {
  const matches = text.match(/\b(?:import|require)\b/g);
  return matches === null ? [] : [...matches];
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

test('в тексте моста нет ни одного import и require', () => {
  assert.deepEqual(findModuleImports(bridgeText), []);
});

test('в тексте моста нет абсолютных путей', () => {
  assert.deepEqual(findAbsolutePaths(bridgeText), []);
});

test('в тексте моста нет src/data-model', () => {
  assert.deepEqual(findForgeTree(bridgeText), []);
});

test('самопроверка: проверяющие функции находят каждое нарушение', () => {
  const violating: [string, string][] = [
    ['import', "import { readFileSync } from 'node:fs';"],
    ['require', "const fs = require('node:fs');"],
    ['абсолютный путь в одинарных кавычках', "const cli = '/home/user/forge/cli.ts';"],
    ['абсолютный путь в двойных кавычках', 'const bridge = "/usr/local/bin/forge-bridge.mjs";'],
    ['обращение к дереву forge', 'run("src/data-model/tools/cli.ts", ["call"]);'],
  ];
  for (const [label, line] of violating) {
    if (label === 'import' || label === 'require') {
      assert.ok(findModuleImports(line).length >= 1, `строка с ${label} не найдена проверяющей функцией`);
    } else if (label.startsWith('абсолютный путь')) {
      assert.ok(findAbsolutePaths(line).length >= 1, `строка с ${label} не найдена проверяющей функцией`);
    } else {
      assert.ok(findForgeTree(line).length >= 1, `строка с ${label} не найдена проверяющей функцией`);
    }
  }
  // Чистая строка обращений не находит.
  assert.deepEqual(findModuleImports('const address = DEFAULT_ADDRESS;'), []);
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

test('паритет с мостом сервера: шесть вызовов — равные код, stdout и stderr', async () => {
  const calls: [string, string, Record<string, unknown>][] = [
    ['чтение', 'read_draft', { project: supportProject }],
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
  const forgeRoot = join(import.meta.dirname, '../../..');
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

test('в тексте тестов нет порта сервера по умолчанию', () => {
  const testText = readFileSync(join(import.meta.dirname, 'forge-bridge.test.ts'), 'utf8');
  assert.equal(testText.includes('87' + '65'), false);
});
