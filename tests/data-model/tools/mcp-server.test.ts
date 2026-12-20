// Задача 3.1: сервер forge-tools через транспорт в памяти SDK — перечень
// равен именам каталога, неизвестный аргумент отклонён, форма результата
// у каждого вида инструментов, отказ без причины не отдаётся, значений
// секретных переменных окружения в ответах нет. Задача 5.2 изменения
// model-versioning: инструменты Версионирования и секрет S3.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { InvokeToolUseCase } from '../../../src/data-model/tools/application/invoke-tool.ts';
import { createToolsServer } from '../../../src/data-model/tools/infrastructure/mcp/server.ts';
import { toolDefinitions } from '../../../src/data-model/tools/infrastructure/catalog.ts';
import { NodeToolCommandRunner } from '../../../src/data-model/tools/infrastructure/command-runner.ts';
import { DirectoryProjectFiles } from '../../../src/data-model/tools/infrastructure/project-files.ts';
import { TOOL_NAMES } from '../../../src/data-model/tools/domain/tool.ts';

/** Ответ вызова инструмента: isError задан только при отказе. */
interface ToolResponse {
  readonly isError?: boolean;
  readonly content: readonly { readonly type: string; readonly text?: string }[];
  readonly structuredContent?: unknown;
}

const forgeRoot = resolve(import.meta.dirname, '../../..');
const supportProject = 'tests/support/project';

const SECRETS = {
  POSTGRES_PASSWORD: 'секрет-pg',
  OPENSEARCH_ADMIN_PASSWORD: 'секрет-os',
  FORGE_S3_SECRET_KEY: 'секрет-s3',
};

async function connect(): Promise<Client> {
  const invoke = new InvokeToolUseCase({
    definitions: toolDefinitions,
    runner: new NodeToolCommandRunner({
      forgeRoot,
      env: { PATH: process.env.PATH, ...SECRETS },
    }),
    projectFiles: new DirectoryProjectFiles({ forgeRoot }),
    forgeRoot,
  });
  const server = createToolsServer({ invoke });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'probe', version: '1.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);
  return client;
}

test('перечень инструментов — двадцать одно имя каталога и ни одного сверх', async () => {
  const client = await connect();
  const listed = await client.listTools();
  assert.deepEqual(
    listed.tools.map((tool) => tool.name).sort(),
    [...TOOL_NAMES].sort(),
  );
  await client.close();
});

test('инструмент model_versioning_import неизвестен — import и setup остаются командами', async () => {
  const client = await connect();
  const outcome = await client
    .callTool({ name: 'model_versioning_import', arguments: { model: 'kwork', from: 'models/kwork' } })
    .then(
      (response) => ({ rejected: false, text: JSON.stringify(response) }),
      (error: unknown) => ({ rejected: true, text: String(error) }),
    );
  assert.match(outcome.text, /model_versioning_import/i, 'отклонение называет инструмент');
  await client.close();
});

test('model_versioning_save: путь рабочего каталога вне корня отклонён', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'model_versioning_save',
    arguments: { project: '../побег' },
  })) as ToolResponse;
  assert.equal(response.isError, true);
  const reason = (response.content as { type: 'text'; text: string }[])[0].text;
  assert.match(reason, /внутри корня forge/);
  await client.close();
});

test('инструмент управления процессом неизвестен', async () => {
  const client = await connect();
  const outcome = await client
    .callTool({ name: 'create_work_order', arguments: {} })
    .then(
      (response) => ({ rejected: false, text: JSON.stringify(response) }),
      (error: unknown) => ({ rejected: true, text: String(error) }),
    );
  assert.match(outcome.text, /create_work_order/i, 'отклонение называет инструмент');
  await client.close();
});

test('неизвестный аргумент отклонён с именем аргумента, команда не выполнена', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'model_check',
    arguments: { project: supportProject, surprise: 1 },
  })) as ToolResponse;
  assert.equal(response.isError, true);
  const reason = (response.content as { type: 'text'; text: string }[])[0].text;
  assert.match(reason, /surprise/);
  await client.close();
});

test('форма результата команды: exitCode, stdout, stderr, command', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'model_check',
    arguments: { project: supportProject },
  })) as ToolResponse;
  assert.equal(response.isError === true, false, 'не отказ');
  const payload = response.structuredContent as {
    command: string;
    exitCode: number;
    stdout: string;
    stderr: string;
  };
  assert.equal(payload.exitCode, 0, `stderr: ${payload.stderr}`);
  assert.match(payload.command, /data-modeling\/cli\.ts tests\/support\/project check/);
  assert.match(payload.stdout, /нарушений нет| черновик/i);
  await client.close();
});

test('ненулевой код команды — результат, а не ошибка инструмента', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'verification_database_ping',
    arguments: {},
  })) as ToolResponse;
  assert.equal(response.isError === true, false, 'не отказ');
  const payload = response.structuredContent as { exitCode: number; stderr: string };
  assert.equal(payload.exitCode, 2);
  assert.match(payload.stderr, /Служба (PostgreSQL|OpenSearch)/, 'причина — в stderr результата');
  await client.close();
});

test('форма результата чтения: перечень файлов с содержимым и суммой', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'read_draft',
    arguments: { project: supportProject },
  })) as ToolResponse;
  assert.equal(response.isError === true, false, 'не отказ');
  const payload = response.structuredContent as {
    files: { path: string; size: number; sha256: string; content: string }[];
  };
  const paths = payload.files.map((file) => file.path);
  assert.equal(paths.includes('buf.yaml'), true, `файлы: ${paths.join(', ')}`);
  assert.equal(paths.includes('forge.yaml'), false, 'файла конфигурации целей в перечне нет');
  assert.equal(paths.includes('vendor/googleapis/google/type/date.proto'), true, 'модуль целиком: vendor/');
  assert.equal(paths.includes('proto/experience/example/v1/example.proto'), true, 'файл модели — по адресу пространства имён');
  for (const file of payload.files) {
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
    assert.equal(file.size, Buffer.byteLength(file.content, 'utf8'));
  }
  await client.close();
});

test('Прежний forge.yaml: файл конфигурации целей в каталоге проекта не возвращён, прочие файлы модуля возвращены', async () => {
  const client = await connect();
  const projectDir = await mkdtemp(join(forgeRoot, '.tmp/tools-mcp-former-config-'));
  const project = relative(forgeRoot, projectDir);
  try {
    await mkdir(join(projectDir, 'proto'));
    await writeFile(join(projectDir, 'buf.yaml'), 'version: v2\n');
    await writeFile(join(projectDir, 'forge.yaml'), 'targets: {}\n');
    await writeFile(join(projectDir, 'proto', 'model.proto'), 'syntax = "proto3";\n');
    const response = (await client.callTool({ name: 'read_draft', arguments: { project } })) as ToolResponse;
    assert.equal(response.isError === true, false, 'не отказ');
    const payload = response.structuredContent as { files: { path: string; content: string }[] };
    assert.deepEqual(
      payload.files.map((file) => file.path),
      ['buf.yaml', 'proto/model.proto'],
      'файл конфигурации целей не читается',
    );
  } finally {
    await client.close();
    await rm(projectDir, { recursive: true, force: true });
  }
});

test('read_apply_data_kit: результат команды экспорта документом — код 0 и комплект в stdout', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'read_apply_data_kit',
    arguments: { project: supportProject },
  })) as ToolResponse;
  assert.equal(response.isError === true, false, 'не отказ');
  const payload = response.structuredContent as { command: string; exitCode: number; stdout: string; stderr: string };
  assert.equal(payload.exitCode, 0, `stderr: ${payload.stderr}`);
  assert.match(payload.command, /apply\/cli\.ts tests\/support\/project export --stdout/);

  const document = JSON.parse(payload.stdout) as { files: { path: string; size: number; sha256: string }[] };
  const paths = document.files.map((file) => file.path);
  for (const required of [
    'changelogs/root-changelog.xml',
    'opensearch/customer.json',
    'liquibase_libs/postgresql-42.7.14.jar',
    'README.md',
    'apply.sh',
    'manifest.json',
  ]) {
    assert.equal(paths.includes(required), true, `в документе нет ${required}: ${paths.join(', ')}`);
  }
  for (const file of document.files) {
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
  await client.close();
});

test('чтение без материала — пустой перечень, не отказ', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'read_apply_data',
    arguments: { project: '.tmp/tools-mcp-empty-probe' },
  })) as ToolResponse;
  assert.equal(response.isError === true, false, 'не отказ');
  const payload = response.structuredContent as { files: unknown[] };
  assert.deepEqual(payload.files, []);
  await client.close();
});

test('путь вне корня — отказ с причиной, команда не выполнена', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'model_check',
    arguments: { project: '../другой-проект' },
  })) as ToolResponse;
  assert.equal(response.isError, true);
  const reason = (response.content as { type: 'text'; text: string }[])[0].text;
  assert.match(reason, /внутри корня forge/);
  await client.close();
});

test('значений секретных переменных окружения в ответах нет', async () => {
  const client = await connect();
  const listed = await client.listTools();
  const response = (await client.callTool({
    name: 'verification_database_ping',
    arguments: {},
  })) as ToolResponse;
  const dump = JSON.stringify({ listed, response });
  assert.equal(dump.includes('секрет-pg'), false);
  assert.equal(dump.includes('секрет-os'), false);
  await client.close();
});

// Задача 5.2 изменения model-versioning: секрет S3 не попадает в ответы.
test('значения ключей доступа S3 в ответах нет', async () => {
  const client = await connect();
  const listed = await client.listTools();
  const response = (await client.callTool({
    name: 'model_versioning_open',
    arguments: { model: 'kwork' },
  })) as ToolResponse;
  const dump = JSON.stringify({ listed, response });
  assert.equal(dump.includes('секрет-s3'), false);
  await client.close();
});

// Задача 5.2: сквозной вызов Версионирования — сервер запускает настоящую
// команду open; без ключей S3 команда не начинается, код 2 — в stderr.
test('model_versioning_open: настоящая команда без ключей S3 — код 2 в результате', async () => {
  const client = await connect();
  const response = (await client.callTool({
    name: 'model_versioning_open',
    arguments: { project: 'experience', model: 'kwork' },
  })) as ToolResponse;
  assert.equal(response.isError === true, false, 'не ошибка инструмента');
  const payload = response.structuredContent as {
    command: string;
    exitCode: number;
    stdout: string;
    stderr: string;
  };
  assert.match(payload.command, /versioning\/cli\.ts open --project experience --model kwork/);
  assert.equal(payload.exitCode, 2, `stdout: ${payload.stdout}`);
  assert.match(payload.stderr, /FORGE_S3_ACCESS_KEY не задана/);
  await client.close();
});
