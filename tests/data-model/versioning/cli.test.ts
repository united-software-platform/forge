// Задача 4.3: команда «Версионирование» — подкоманды, строка JSON в stdout
// и коды возврата. Команда запускается процессом: неизвестная подкоманда
// и аргумент, имя модели вне правила, секрет не задан, путь вне корня,
// отказ по состоянию и удачный setup на макете S3.
// Задача 3.3 изменения apply-data-history: маршруты макета S3 отвечают
// по ключам истории и области версии; import публикует Версию модели 1
// с changeset в истории, open читает её по ключам манифеста.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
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

test('import публикует Версию модели 1 с changeset в истории; open читает по ключам', async () => {
  // Макет S3 с памятью: PUT складывает объекты и журнал ключей, GET отдаёт —
  // маршруты отвечают и по ключам истории, и по ключам области версии.
  const objects = new Map<string, Buffer>();
  const puts: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    if (request.method === 'HEAD') {
      response.writeHead(200).end();
      return;
    }
    if (request.method === 'PUT') {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        objects.set(path, Buffer.concat(chunks));
        puts.push(path);
        response.writeHead(200).end();
      });
      return;
    }
    if (request.method === 'GET') {
      const object = objects.get(path);
      if (object === undefined) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': object.length });
      response.end(object);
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
    const env = { ...KEYS, FORGE_S3_ENDPOINT: `http://127.0.0.1:${address.port}` };

    const imported = await run(['import', '--model', 'example', '--from', 'tests/support/project'], env);
    assert.equal(imported.code, 0, imported.stderr);
    const importLine = JSON.parse(imported.stdout) as { readonly status: string; readonly version: number };
    assert.equal(importLine.status, 'published');
    assert.equal(importLine.version, 1, 'импорт публикует первую Версию модели');

    // Changeset — в истории наката модели; в области Версии модели их нет.
    const historyPuts = puts.filter((key) => key.startsWith('/forge/models/example/changelog/objects/'));
    assert.ok(historyPuts.length > 0, 'changeset записаны в историю');
    assert.equal(
      puts.some((key) => /^\/forge\/models\/example\/versions\/1\/kit\/changelogs\/objects\//.test(key)),
      false,
      'в области Версии модели changeset нет',
    );
    assert.ok(puts.includes('/forge/models/example/versions/1/model/buf.yaml'), 'модуль модели — в области версии');
    assert.ok(puts.includes('/forge/models/example/versions/1/kit/changelogs/root-changelog.xml'), 'корневой changelog — упаковка в области версии');
    assert.ok(puts.includes('/forge/models/example/versions/1/kit/manifest.json'), 'манифест комплекта — упаковка в области версии');
    assert.equal(puts[puts.length - 2], '/forge/models/example/versions/1/manifest.json', 'манифест версии — предпоследний');
    assert.equal(puts[puts.length - 1], '/forge/models/example/latest.json', 'latest.json замыкает публикацию');

    const manifest = JSON.parse((objects.get('/forge/models/example/versions/1/manifest.json') ?? Buffer.alloc(0)).toString('utf8')) as {
      readonly layout?: number;
      readonly files: readonly { readonly path: string; readonly key?: string }[];
    };
    assert.equal(manifest.layout, 2);
    const changeset = manifest.files.find((entry) => entry.path === 'kit/changelogs/objects/types/Version20261216101000_create_type_order_status.sql');
    assert.notEqual(changeset, undefined, 'манифест перечисляет changeset');
    assert.equal(changeset?.key, 'changelog/objects/types/Version20261216101000_create_type_order_status.sql', 'с ключом истории');
    const index = manifest.files.find((entry) => entry.path === 'kit/opensearch/order.json');
    assert.equal(index?.key, 'versions/1/opensearch/order.json', 'Index JSON — с ключом области версии');

    // Открытие поверх раскладки 2: маршруты отдают changeset по ключам истории,
    // состояние и упаковку — по ключам области версии; base/kit/ собран.
    const opened = await run(['open', '--model', 'example'], env);
    assert.equal(opened.code, 0, opened.stderr);
    const openLine = JSON.parse(opened.stdout) as {
      readonly status: string;
      readonly kind: string;
      readonly baseVersion: number;
      readonly workDir: string;
      readonly baseKitDir: string;
    };
    assert.equal(openLine.kind, 'changed');
    assert.equal(openLine.baseVersion, 1);
    const baseChangeset = await readFile(
      join(FORGE_ROOT, openLine.baseKitDir, 'changelogs', 'objects', 'types', 'Version20261216101000_create_type_order_status.sql'),
    );
    const historyBytes = objects.get('/forge/models/example/changelog/objects/types/Version20261216101000_create_type_order_status.sql') ?? Buffer.alloc(0);
    assert.ok(baseChangeset.equals(historyBytes), 'changeset в base/kit/ равен файлу истории');

    const cleaned = await run(['clean', '--work', openLine.workDir], env);
    assert.equal(cleaned.code, 0, cleaned.stderr);
  } finally {
    server.close();
  }
});
