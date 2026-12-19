// Задача 2.2, задача 3.2: клиент S3 на макете хранилища — подпись
// в заголовках каждого запроса, чтение и запись объектов, отсутствие
// объекта — null, теги записи — заголовок x-amz-tagging, чтение и запись
// lifecycle — запросы ?lifecycle, отказ доступа и недоступный адрес —
// ошибка окружения с причиной.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { S3Client } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string;
  readonly contentSha256: string | undefined;
  readonly tagHeader: string | undefined;
  readonly body: Buffer;
}

/** Макет S3: сохраняет объекты и lifecycle в памяти и записывает подписанные
 *  запросы. Слушает с портом 0; адрес известен после старта — S3Mock.start(). */
class S3Mock {
  readonly objects = new Map<string, Buffer>();
  lifecycle: string | null = null;
  readonly requests: RecordedRequest[] = [];
  private readonly server: Server;
  private readonly listening: Promise<void>;
  private failing = false;
  address = '';

  private constructor() {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks);
        this.requests.push({
          method: request.method ?? '',
          path: request.url ?? '',
          authorization: String(request.headers.authorization ?? ''),
          contentSha256: request.headers['x-amz-content-sha256'] as string | undefined,
          tagHeader: request.headers['x-amz-tagging'] as string | undefined,
          body,
        });
        if (this.failing) {
          response.writeHead(403).end();
          return;
        }
        const url = new URL(request.url ?? '/', 'http://mock');
        const path = url.pathname.replace(/\/$/, '');
        if (url.search === '?lifecycle' && path === '/forge') {
          if (request.method === 'GET') {
            if (this.lifecycle === null) {
              response.writeHead(404).end();
              return;
            }
            response.writeHead(200).end(this.lifecycle);
            return;
          }
          if (request.method === 'PUT') {
            this.lifecycle = body.toString('utf8');
            response.writeHead(200).end();
            return;
          }
        }
        if (request.method === 'HEAD') {
          response.writeHead(this.objects.has(path) ? 200 : 404).end();
          return;
        }
        if (request.method === 'PUT') {
          this.objects.set(path, body);
          response.writeHead(200).end();
          return;
        }
        if (request.method === 'GET') {
          const stored = this.objects.get(url.pathname);
          if (stored === undefined) {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200).end(stored);
          return;
        }
        if (request.method === 'DELETE') {
          const removed = this.objects.delete(url.pathname);
          response.writeHead(removed ? 204 : 404).end();
          return;
        }
        response.writeHead(405).end();
      });
    });
    this.server = server;
    this.listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  }

  static async start(): Promise<S3Mock> {
    const mock = new S3Mock();
    await mock.listening;
    const address = mock.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('макет S3 не выдал порт');
    }
    mock.address = `http://127.0.0.1:${address.port}`;
    return mock;
  }

  refuseAccess(): void {
    this.failing = true;
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

function client(mock: S3Mock): S3Client {
  return new S3Client({
    endpoint: mock.address,
    bucket: 'forge',
    region: 'us-east-1',
    accessKey: 'test-key',
    secretKey: 'test-secret',
  });
}

test('запись и чтение объекта: подпись и сумма тела в заголовках', async () => {
  const mock = await S3Mock.start();
  try {
    const s3 = client(mock);
    const bytes = new TextEncoder().encode('модель');
    await s3.putObject('models/kwork/changes/a/model/buf.yaml', bytes);

    assert.equal(mock.requests.length, 1);
    const [request] = mock.requests;
    assert.equal(request.method, 'PUT');
    assert.equal(request.path, '/forge/models/kwork/changes/a/model/buf.yaml');
    assert.match(request.authorization, /^AWS4-HMAC-SHA256 Credential=test-key\//);
    assert.equal(request.contentSha256, createHash('sha256').update(bytes).digest('hex'));

    const stored = await s3.getObject('models/kwork/changes/a/model/buf.yaml');
    assert.deepEqual(stored, bytes);
  } finally {
    await mock.close();
  }
});

test('объекта нет — null, не ошибка', async () => {
  const mock = await S3Mock.start();
  try {
    const stored = await client(mock).getObject('models/kwork/latest.json');
    assert.equal(stored, null);
  } finally {
    await mock.close();
  }
});

test('бакет: головы нет — false, после создания — true', async () => {
  const mock = await S3Mock.start();
  try {
    const s3 = client(mock);
    assert.equal(await s3.headBucket(), false);
    await s3.createBucket();
    assert.equal(await s3.headBucket(), true);
    assert.equal(mock.requests[0].method, 'HEAD');
    assert.equal(mock.requests[1].method, 'PUT');
    assert.equal(mock.requests[1].path, '/forge/');
  } finally {
    await mock.close();
  }
});

test('удаление объекта идемпотентно: отсутствие — не ошибка', async () => {
  const mock = await S3Mock.start();
  try {
    const s3 = client(mock);
    await s3.putObject('models/kwork/changes/a/files.json', new TextEncoder().encode('{}'));
    await s3.deleteObject('models/kwork/changes/a/files.json');
    await s3.deleteObject('models/kwork/changes/a/files.json');
    assert.equal(await s3.getObject('models/kwork/changes/a/files.json'), null);
  } finally {
    await mock.close();
  }
});

test('запись с тегами: заголовок x-amz-tagging подписан вместе с запросом', async () => {
  const mock = await S3Mock.start();
  try {
    const s3 = client(mock);
    await s3.putObject('models/kwork/changes/a/files.json', new TextEncoder().encode('{}'), {
      'forge-kind': 'draft',
    });

    const [request] = mock.requests;
    assert.equal(request.tagHeader, 'forge-kind=draft');
    assert.match(request.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-tagging/);

    await s3.putObject('models/kwork/latest.json', new TextEncoder().encode('{}'));
    assert.equal(mock.requests[1].tagHeader, undefined);
    assert.match(mock.requests[1].authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date/);
  } finally {
    await mock.close();
  }
});

test('lifecycle: нет конфигурации — пустая строка, запись читается назад', async () => {
  const mock = await S3Mock.start();
  try {
    const s3 = client(mock);
    assert.equal(await s3.getLifecycle(), '');
    assert.equal(mock.requests[0].method, 'GET');
    assert.equal(mock.requests[0].path, '/forge/?lifecycle');

    const xml = '<LifecycleConfiguration><Rule><ID>draft</ID></Rule></LifecycleConfiguration>';
    await s3.putLifecycle(xml);
    assert.equal(mock.requests[1].method, 'PUT');
    assert.equal(mock.requests[1].path, '/forge/?lifecycle');
    assert.equal(mock.requests[1].body.toString('utf8'), xml);

    assert.equal(await s3.getLifecycle(), xml);
  } finally {
    await mock.close();
  }
});

test('отказ доступа — ошибка окружения с именами переменных ключей', async () => {
  const mock = await S3Mock.start();
  mock.refuseAccess();
  try {
    const s3 = client(mock);
    await assert.rejects(() => s3.putObject('models/kwork/latest.json', new Uint8Array(0)), (error: unknown) => {
      assert.ok(error instanceof EnvironmentError);
      assert.match(error.message, /S3 отказал в доступе/);
      assert.match(error.message, /FORGE_S3_ACCESS_KEY и FORGE_S3_SECRET_KEY/);
      return true;
    });
  } finally {
    await mock.close();
  }
});

test('недоступный адрес — ошибка окружения с адресом S3', async () => {
  const s3 = new S3Client({
    endpoint: 'http://127.0.0.1:1',
    bucket: 'forge',
    region: 'us-east-1',
    accessKey: 'test-key',
    secretKey: 'test-secret',
    timeoutMs: 2_000,
  });
  await assert.rejects(() => s3.getObject('models/kwork/latest.json'), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /S3 недоступен: http:\/\/127\.0\.0\.1:1/);
    return true;
  });
});
