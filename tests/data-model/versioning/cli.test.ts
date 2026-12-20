// Задача 4.3: команда «Версионирование» — подкоманды, строка JSON в stdout
// и коды возврата. Команда запускается процессом: неизвестная подкоманда
// и аргумент, имя модели вне правила, секрет не задан, путь вне корня,
// отказ по состоянию и удачный setup на макете S3.
// Задача 2.4 изменения apply-data-per-project: адрес проекта — дерево
// Liquibase в models/<проект>/apply-data/liquibase/changelogs/, индексы
// в apply-data/opensearch/v1/, модуль в model/, манифест layout 5 в корне
// адреса проекта; import без --model публикует каталог со всеми пакетами,
// import с --model — код 2, пакет вне пространства имён проекта — код 1.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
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
function s3SetupMock(): Promise<{ readonly server: Server; readonly address: string; readonly requests: string[] }> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    if (request.method === 'HEAD') {
      response.writeHead(200).end();
      return;
    }
    if (request.method === 'PUT') {
      response.writeHead(200).end();
      return;
    }
    // GET ?lifecycle и чтение описания упаковки — конфигурации нет.
    response.writeHead(404).end();
  });
  return new Promise((resolveMock) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('макет S3 не выдал порт');
      }
      resolveMock({ server, address: `http://127.0.0.1:${address.port}`, requests });
    });
  });
}

const KEYS = { FORGE_S3_ACCESS_KEY: 'test-key', FORGE_S3_SECRET_KEY: 'test-secret' };
const PROJECT = 'experience';

test('неизвестная подкоманда — код 2, stderr, пустой stdout', async () => {
  const runResult = await run(['unknown'], KEYS);
  assert.equal(runResult.code, 2);
  assert.equal(runResult.stdout, '');
  assert.match(runResult.stderr, /подкоманда не задана или неизвестна/);
});

test('неизвестный аргумент — код 2', async () => {
  const runResult = await run(['open', '--project', PROJECT, '--model', 'kwork', '--лишний'], KEYS);
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /аргументы команды не разобраны/);
});

test('имя модели вне правила — код 2, к S3 обращения нет', async () => {
  const runResult = await run(['open', '--project', PROJECT, '--model', 'shop/orders'], KEYS);
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /имя модели/);
});

test('секрет не задан — код 2 с именем переменной', async () => {
  const runResult = await run(['open', '--project', PROJECT, '--model', 'kwork'], {});
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /FORGE_S3_ACCESS_KEY не задана/);
});

test('ключ доступа аргументом — код 2', async () => {
  const runResult = await run(['open', '--project', PROJECT, '--model', 'kwork', '--access-key', 'X'], KEYS);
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
  const runResult = await run(['open', '--project', PROJECT, '--model', 'kwork'], { ...KEYS, FORGE_S3_ENDPOINT: 'http://127.0.0.1:1' });
  assert.equal(runResult.code, 2);
  assert.match(runResult.stderr, /S3 недоступен: http:\/\/127\.0\.0\.1:1/);
});

test('setup на макете S3 — код 0, lifecycle и упаковка записаны', async () => {
  const mock = await s3SetupMock();
  try {
    const runResult = await run(['setup'], { ...KEYS, FORGE_S3_ENDPOINT: mock.address });
    assert.equal(runResult.code, 0, runResult.stderr);
    assert.equal(runResult.stderr, '');
    const line = JSON.parse(runResult.stdout) as { readonly status: string };
    assert.equal(line.status, 'exists');
    assert.ok(mock.requests.includes('GET /forge/?lifecycle'), 'конфигурация lifecycle прочитана до записи');
    assert.ok(mock.requests.includes('PUT /forge/?lifecycle'), 'правило lifecycle записано');
    assert.ok(mock.requests.some((lineRequest) => /^PUT \/forge\/kit\/[0-9a-f]{64}\/kit\.json$/.test(lineRequest)), 'описание упаковки записано под суммой');
    assert.equal(mock.requests.at(-1), 'PUT /forge/kit/current.json', 'kit/current.json — последняя запись');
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
    assert.equal(runResult.code, 0, runResult.stderr);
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
    if (request.method === 'GET' && path.endsWith('/manifest.json')) {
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
    const open = await run(['open', '--project', PROJECT, '--model', 'kwork'], {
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

test('import с --model — код 2: модель не задаётся', async () => {
  const runResult = await run(['import', '--project', PROJECT, '--model', 'example', '--from', 'tests/support/project'], KEYS);
  assert.equal(runResult.code, 2);
  assert.equal(runResult.stdout, '');
  assert.match(runResult.stderr, /import: модель не задаётся/);
});

test('import каталога с пакетом вне пространства имён — код 1 с именем файла', async () => {
  // Макет S3: бакет есть, манифеста проекта нет — отказ возникает по
  // состоянию материала, до всякой записи.
  const server = createServer((request, response) => {
    if (request.method === 'HEAD') {
      response.writeHead(200).end();
      return;
    }
    response.writeHead(404).end();
  });
  const listening = new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  await listening;
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('макет S3 не выдал порт');
    }
    const dir = await mkdtemp(join(FORGE_ROOT, '.tmp/forge-import-'));
    try {
      await mkdir(join(dir, 'proto/other/order/v1'), { recursive: true });
      await writeFile(join(dir, 'buf.yaml'), 'modules:\n  - path: proto\n', 'utf8');
      await writeFile(join(dir, 'proto/other/order/v1/order.proto'), 'syntax = "proto3";\n', 'utf8');
      const runResult = await run(['import', '--project', PROJECT, '--from', dir], {
        ...KEYS,
        FORGE_S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
      });
      assert.equal(runResult.code, 1);
      assert.equal(runResult.stdout, '');
      assert.match(runResult.stderr, /файл модуля вне пространства имён проекта proto\/experience\/: proto\/other\/order\/v1\/order\.proto/);
    } finally {
      await import('node:fs/promises').then((fs) => fs.rm(dir, { recursive: true, force: true }));
    }
  } finally {
    server.close();
  }
});

test('import публикует первую Версию модели проекта с changeset в дереве Liquibase; open читает по путям манифеста', async () => {
  // Макет S3 с памятью: PUT складывает объекты и журнал ключей, GET отдаёт —
  // маршруты отвечают и по ключам дерева Liquibase, и по ключам областей
  // модели. Действующая упаковка засеяна заранее — как её записывает
  // подготовка бакета: current.json, kit.json и файлы упаковки под суммой
  // описания.
  const readmeBytes = Buffer.from('readme упаковки', 'utf8');
  const packagingSha = createHash('sha256').update(Buffer.from(JSON.stringify({
    files: [{ path: 'README.md', sha256: createHash('sha256').update(readmeBytes).digest('hex'), size: readmeBytes.length }],
    applyCommands: [],
    consumerParameters: [],
  }))).digest('hex');
  const objects = new Map<string, Buffer>([
    ['/forge/kit/current.json', Buffer.from(`${JSON.stringify({ sha256: packagingSha })}\n`, 'utf8')],
    [`/forge/kit/${packagingSha}/README.md`, readmeBytes],
  ]);
  objects.set(
    `/forge/kit/${packagingSha}/kit.json`,
    Buffer.from(
      `${JSON.stringify({
        files: [{ path: 'README.md', sha256: createHash('sha256').update(readmeBytes).digest('hex'), size: readmeBytes.length }],
        applyCommands: [],
        consumerParameters: [],
      }, null, 2)}\n`,
      'utf8',
    ),
  );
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
    const root = `/forge/models/${PROJECT}`;
    // Имена changeset учебного проекта нестабильны: apply-data/
    // восстанавливается командой вывода с текущей отметкой времени — имя
    // читается из каталога, а не зашивается.
    const typesSql = (await readdir(join(FORGE_ROOT, 'tests/support/project/apply-data/changelogs/objects/types')))
      .filter((name) => name.endsWith('.sql'))
      .sort();
    assert.equal(typesSql.length > 0, true, 'учебный проект подготовлен: mise run model-apply-data');

    const imported = await run(['import', '--project', PROJECT, '--from', 'tests/support/project'], env);
    assert.equal(imported.code, 0, imported.stderr);
    const importLine = JSON.parse(imported.stdout) as { readonly status: string; readonly version: string };
    assert.equal(importLine.status, 'published');
    assert.equal(importLine.version, 'v1', 'импорт публикует первую Версию модели проекта');

    // Changeset — в дереве Liquibase модели; папок версии нет.
    const historyPuts = puts.filter((key) => key.startsWith(`${root}/apply-data/liquibase/changelogs/objects/`));
    assert.ok(historyPuts.length > 0, 'changeset записаны в дерево Liquibase');
    assert.ok(puts.includes(`${root}/apply-data/liquibase/changelogs/root-changelog.xml`), 'корневой changelog — рядом с objects/');
    assert.ok(puts.includes(`${root}/model/buf.yaml`), 'модуль модели — в model/ без папки версии');
    assert.ok(puts.includes(`${root}/model/proto/experience/example/v1/example.proto`), 'файл модели — по адресу пространства имён');
    assert.ok(puts.includes(`${root}/apply-data/opensearch/v1/order.json`), 'Index JSON — в opensearch/v1/');
    assert.equal(puts.some((key) => key.includes('kit-manifest.json')), false, 'манифест комплекта в S3 не хранится');
    assert.equal(puts.some((key) => key.startsWith(`/forge/kit/${packagingSha}/`)), false, 'упаковку публикация не пишет');
    assert.equal(puts[puts.length - 1], `${root}/manifest.json`, 'манифест замыкает публикацию');

    const manifest = JSON.parse((objects.get(`${root}/manifest.json`) ?? Buffer.alloc(0)).toString('utf8')) as {
      readonly layout?: number;
      readonly version?: string;
      readonly files: readonly { readonly path: string }[];
    };
    assert.equal(manifest.layout, 5);
    assert.equal(manifest.version, 'v1');
    assert.equal('model' in manifest, false, 'поля model в манифесте нет');
    const changesetPath = `models/${PROJECT}/apply-data/liquibase/changelogs/objects/types/${typesSql[0]}`;
    assert.notEqual(manifest.files.find((entry) => entry.path === changesetPath), undefined, 'манифест перечисляет changeset путём от корня бакета');
    assert.notEqual(
      manifest.files.find((entry) => entry.path === `models/${PROJECT}/apply-data/opensearch/v1/order.json`),
      undefined,
      'Index JSON — путём opensearch/v1/',
    );
    assert.notEqual(
      manifest.files.find((entry) => entry.path === `kit/${packagingSha}/README.md`),
      undefined,
      'упаковка — путём каталога под суммой описания',
    );

    // Открытие поверх Версии модели: маршруты отдают файлы по путям
    // манифеста; base/kit/ собран без упаковки.
    const opened = await run(['open', '--project', PROJECT, '--model', 'example'], env);
    assert.equal(opened.code, 0, opened.stderr);
    const openLine = JSON.parse(opened.stdout) as {
      readonly status: string;
      readonly kind: string;
      readonly baseManifestSha256?: string;
      readonly workDir: string;
      readonly baseKitDir: string;
    };
    assert.equal(openLine.kind, 'changed');
    assert.match(openLine.baseManifestSha256 ?? '', /^[0-9a-f]{64}$/, 'открытие называет сумму манифеста базовой Версии модели');
    const baseChangeset = await readFile(
      join(FORGE_ROOT, openLine.baseKitDir, 'changelogs', 'objects', 'types', typesSql[0]),
    );
    const historyBytes = objects.get(`${root}/apply-data/liquibase/changelogs/objects/types/${typesSql[0]}`) ?? Buffer.alloc(0);
    assert.ok(baseChangeset.equals(historyBytes), 'changeset в base/kit/ равен файлу дерева Liquibase');

    const cleaned = await run(['clean', '--work', openLine.workDir], env);
    assert.equal(cleaned.code, 0, cleaned.stderr);
  } finally {
    server.close();
  }
});
