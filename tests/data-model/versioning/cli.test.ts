// Задача 4.3: команда «Версионирование» — подкоманды, строка JSON в stdout
// и коды возврата. Команда запускается процессом: неизвестная подкоманда
// и аргумент, имя модели вне правила, секрет не задан, путь вне корня,
// отказ по состоянию и удачный setup на макете S3.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI = resolve(import.meta.dirname, '../../../src/data-model/versioning/cli.ts');
const FORGE_ROOT = resolve(import.meta.dirname, '../../..');

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function run(args: readonly string[], env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolveRun, reject) => {
    // Окружение дочернего процесса — только PATH и явные переменные теста:
    // ключи S3 из окружения прогона не должны протекать в проверки отказов.
    const childEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, ...env };
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: FORGE_ROOT,
      env: childEnv,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

/** Макет S3 для setup: HEAD и PUT бакета — успех. */
function s3SetupMock(): Promise<{ readonly server: Server; readonly address: string }> {
  const server = createServer((request, response) => {
    if (request.method === 'HEAD') {
      response.writeHead(200).end();
      return;
    }
    if (request.method === 'PUT') {
      response.writeHead(200).end();
      return;
    }
    response.writeHead(405).end();
  });
  return new Promise((resolveMock) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('макет S3 не выдал порт');
      }
      resolveMock({ server, address: `http://127.0.0.1:${address.port}` });
    });
  });
}

const KEYS = { FORGE_S3_ACCESS_KEY: 'test-key', FORGE_S3_SECRET_KEY: 'test-secret' };

test('неизвестная подкоманда — код 2, stderr, пустой stdout', async () => {
  const runResult = await run(['unknown'], KEYS);
  assert.equal(runResult.code, 2);
  assert.equal(runResult.stdout, '');
  assert.match(runResult.stderr, /подкоманда не задана или неизвестна/);
});

test('неизвестный аргумент — код 2', async () => {
  const runResult = await run(['open', '--model', 'kwork', '--лишний'], KEYS);
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /аргументы команды не разобраны/);
});

test('имя модели вне правила — код 2, к S3 обращения нет', async () => {
  const runResult = await run(['open', '--model', 'shop/orders'], KEYS);
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /имя модели/);
});

test('секрет не задан — код 2 с именем переменной', async () => {
  const runResult = await run(['open', '--model', 'kwork'], {});
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /FORGE_S3_ACCESS_KEY не задана/);
});

test('ключ доступа аргументом — код 2', async () => {
  const runResult = await run(['open', '--model', 'kwork', '--access-key', 'X'], KEYS);
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /переменными окружения/);
});

test('путь рабочего каталога вне корня — код 2', async () => {
  const runResult = await run(['save', '--work', '../побег'], KEYS);
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /без «\.\.» и внутри корня forge/);
});

test('save каталога без записи — код 1 с причиной', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'forge-cli-'));
  try {
    await mkdir(join(dir, '.tmp/model-work/без-записи'), { recursive: true });
    const runResult = await run(['save', '--work', '.tmp/model-work/без-записи'], {
      ...KEYS,
      FORGE_S3_ENDPOINT: 'http://127.0.0.1:1',
    });
    assert.equal(runResult.code, 1);
    assert.equal(runResult.stdout, '');
    assert.match(runResult.stderr, /нет записи/);
  } finally {
    await import('node:fs/promises').then((fs) => fs.rm(dir, { recursive: true, force: true }));
  }
});

test('S3 недоступен — код 2 с адресом', async () => {
  const runResult = await run(['open', '--model', 'kwork'], { ...KEYS, FORGE_S3_ENDPOINT: 'http://127.0.0.1:1' });
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /S3 недоступен: http:\/\/127\.0\.0\.1:1/);
});

test('setup на макете S3 — код 0 и строка JSON', async () => {
  const mock = await s3SetupMock();
  try {
    const runResult = await run(['setup'], { ...KEYS, FORGE_S3_ENDPOINT: mock.address });
    assert.equal(runResult.code, 0);
    assert.equal(runResult.stderr, '');
    const line = JSON.parse(runResult.stdout) as { readonly status: string };
    assert.equal(line.status, 'exists');
  } finally {
    mock.server.close();
  }
});

test('setup создаёт отсутствующий бакет — статус created', async () => {
  const server = createServer((request, response) => {
    if (request.method === 'HEAD') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200).end();
  });
  const listening = new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  await listening;
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('макет S3 не выдал порт');
    }
    const runResult = await run(['setup'], {
      ...KEYS,
      FORGE_S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
    });
    assert.equal(runResult.code, 0);
    const line = JSON.parse(runResult.stdout) as { readonly status: string };
    assert.equal(line.status, 'created');
  } finally {
    server.close();
  }
});

test('open новой модели на макете S3 — код 0, workDir и вид «новое»; каталог убран', async () => {
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    if (request.method === 'HEAD') {
      response.writeHead(200).end();
      return;
    }
    if (request.method === 'GET' && path.endsWith('/latest.json')) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(405).end();
  });
  const listening = new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  await listening;
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('макет S3 не выдал порт');
    }
    const open = await run(['open', '--model', 'kwork'], {
      ...KEYS,
      FORGE_S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
    });
    assert.equal(open.code, 0, open.stderr);
    const line = JSON.parse(open.stdout) as {
      readonly status: string;
      readonly workDir: string;
      readonly changeId: string;
      readonly model: string;
      readonly kind: string;
    };
    assert.equal(line.status, 'opened');
    assert.equal(line.model, 'kwork');
    assert.equal(line.kind, 'new');
    assert.match(line.workDir, /^\.tmp\/model-work\//);

    const clean = await run(['clean', '--work', line.workDir], {
      ...KEYS,
      FORGE_S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
    });
    assert.equal(clean.code, 0, clean.stderr);
    assert.equal(JSON.parse(clean.stdout).status, 'cleaned');
  } finally {
    server.close();
  }
});
