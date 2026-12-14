// Доказательство «рабочая» операции «Версионирование»: на MinIO окружения
// подготавливается бакет, открывается Изменение модели, командами
// формирования строится учебная модель, выводятся Данные наката, черновик
// записывается в S3, публикация создаёт Версию модели 1 с комплектом,
// скачанные по манифесту файлы равны рабочему каталогу, повторное открытие
// получает Версию модели 1 как базовую, созданное убирается — и рабочий
// каталог, и объекты учебной модели в S3. При недоступном MinIO проверка
// завершается ошибкой с именем службы.

import { spawn } from 'node:child_process';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { S3Client } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';
import { readS3Environment } from '../../../src/data-model/versioning/infrastructure/s3-environment.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');const CLI = 'src/data-model/versioning/cli.ts';
const MODEL = 'forge-working-check';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function run(node: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [node, ...args], { cwd: forgeRoot, env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

/** Запуск подкоманды «Версионирования»; отказ — провал проверки. */
async function versioning(args: readonly string[]): Promise<{ readonly stdout: string }> {
  const runResult = await run(CLI, args);
  if (runResult.code !== 0) {
    fail(`«Версионирование» ${args.join(' ')} завершилось кодом ${runResult.code}\nstderr: ${runResult.stderr}`);
  }
  return { stdout: runResult.stdout };
}

interface OpenOutput {
  readonly status: string;
  readonly workDir: string;
  readonly changeId: string;
  readonly model: string;
  readonly kind: string;
  readonly baseVersion?: number;
}

interface PublishOutput {
  readonly status: string;
  readonly model: string;
  readonly version: number;
  readonly reference: { readonly model: string; readonly version: number; readonly sha256: string };
}

async function main(): Promise<void> {
  const environment = readS3Environment(process.env);
  const s3 = new S3Client(environment);
  const createdObjects: string[] = [];

  try {
    // Область рабочих каталогов — с чистого листа: прошлые прогоны,
    // оборванные на середине, оставляют каталоги.
    await rm(join(forgeRoot, '.tmp/model-work'), { recursive: true, force: true });

    // 1. Бакет и новое Изменение модели.
    await versioning(['setup']);
    const opened = await versioning(['open', '--model', MODEL]);
    const openOutput = JSON.parse(opened.stdout) as OpenOutput;
    if (openOutput.kind !== 'new' || openOutput.workDir === undefined) {
      fail(`открытие новой модели вернуло неожиданный результат: ${opened.stdout}`);
    }
    const workDir = openOutput.workDir;
    const workAbs = join(forgeRoot, workDir);

    // 2. Учебная модель командами формирования и Данные наката.
    const formation = [
      ['init', 'shop.working.check'],
      ['add-enum', 'OrderStatus', 'NEW', 'PAID', 'CANCELLED'],
      ['add-entity', 'Customer'],
      ['add-attribute', 'Customer', 'name:string'],
      ['add-entity', 'Order'],
      ['add-attribute', 'Order', 'customer:Customer'],
      ['add-attribute', 'Order', 'status:OrderStatus'],
      ['check'],
    ];
    for (const command of formation) {
      const runResult = await run('src/data-model/data-modeling/cli.ts', [workAbs, ...command]);
      if (runResult.code !== 0) {
        fail(`формирование «${command.join(' ')}» дало код ${runResult.code}: ${runResult.stderr}`);
      }
    }
    const output = await run('src/data-model/apply/cli.ts', [workAbs]);
    if (output.code !== 0) {
      fail(`вывод Данных наката дал код ${output.code}: ${output.stderr}`);
    }

    // 3. Черновик записан в S3, публикация создала Версию модели 1.
    await versioning(['save', '--work', workDir]);
    const published = await versioning(['publish', '--work', workDir]);
    const publishOutput = JSON.parse(published.stdout) as PublishOutput;
    if (publishOutput.version !== 1) {
      fail(`первой ожидалась Версия модели 1, получена ${publishOutput.version}`);
    }

    // 4. Скачанное по манифесту равно рабочему каталогу: манифест сверён
    //    со ссылкой, каждый файл — с манифестом, model/ — с каталогом.
    const latestBytes = await s3.getObject(`models/${MODEL}/latest.json`);
    if (latestBytes === null) {
      fail('latest.json не найден после публикации');
    }
    const latest = JSON.parse(new TextDecoder().decode(latestBytes)) as { version: number; manifestSha256: string };
    const { createHash } = await import('node:crypto');
    if (latest.manifestSha256 !== publishOutput.reference.sha256) {
      fail('сумма манифеста из latest.json разошлась со ссылкой публикации');
    }
    const manifestBytes = await s3.getObject(`models/${MODEL}/versions/1/manifest.json`);
    if (manifestBytes === null) {
      fail('манифест версии не найден после публикации');
    }
    const manifestSha = createHash('sha256').update(manifestBytes).digest('hex');
    if (manifestSha !== latest.manifestSha256) {
      fail('манифест версии не сходится с суммой из latest.json');
    }
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as {
      readonly files: readonly { readonly path: string; readonly sha256: string; readonly size: number }[];
    };
    if (manifest.files.length === 0) {
      fail('манифест версии пуст');
    }
    for (const entry of manifest.files) {
      const bytes = await s3.getObject(`models/${MODEL}/versions/1/${entry.path}`);
      if (bytes === null || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
        fail(`файл версии не сходится с манифестом: ${entry.path}`);
      }
      if (entry.path.startsWith('model/')) {
        const onDisk = await readFile(join(workAbs, entry.path.slice('model/'.length)));
        if (!onDisk.equals(bytes)) {
          fail(`файл model/ версии отличается от рабочего каталога: ${entry.path}`);
        }
      }
    }
    const kitChangelog = manifest.files.find((entry) => entry.path === 'kit/changelogs/root-changelog.xml');
    if (kitChangelog === undefined) {
      fail('в Версии модели нет комплекта Данных наката — корневого changelog');
    }

    // 5. Повторное открытие — изменённое, с базовой Версией модели 1,
    //    модуль равен опубликованному; рабочие каталоги убраны.
    const reopened = await versioning(['open', '--model', MODEL]);
    const reopenOutput = JSON.parse(reopened.stdout) as OpenOutput;
    if (reopenOutput.kind !== 'changed' || reopenOutput.baseVersion !== 1) {
      fail(`повторное открытие вернуло неожиданный результат: ${reopened.stdout}`);
    }
    const reopenedBufYaml = await readFile(join(forgeRoot, reopenOutput.workDir, 'buf.yaml'));
    const storedBufYaml = await s3.getObject(`models/${MODEL}/versions/1/model/buf.yaml`);
    if (storedBufYaml === null || !reopenedBufYaml.equals(storedBufYaml)) {
      fail('модуль базовой версии не скачан в новый рабочий каталог');
    }

    await versioning(['clean', '--work', reopenOutput.workDir]);
    await versioning(['clean', '--work', workDir]);

    // 6. Уборка S3: учебная модель удаляется целиком по известным ключам.
    createdObjects.push(`models/${MODEL}/latest.json`, `models/${MODEL}/versions/1/manifest.json`);
    for (const entry of manifest.files) {
      createdObjects.push(`models/${MODEL}/versions/1/${entry.path}`);
    }
    createdObjects.push(`models/${MODEL}/changes/${openOutput.changeId}/files.json`);
    const draftRecord = await s3.getObject(`models/${MODEL}/changes/${openOutput.changeId}/files.json`);
    if (draftRecord !== null) {
      const draft = JSON.parse(new TextDecoder().decode(draftRecord)) as { readonly files: readonly string[] };
      for (const path of draft.files) {
        createdObjects.push(`models/${MODEL}/changes/${openOutput.changeId}/${path}`);
      }
    }
    for (const key of createdObjects) {
      await s3.deleteObject(key);
    }
    await rm(join(forgeRoot, '.tmp/model-work'), { recursive: true, force: true });
    const workParent = join(forgeRoot, '.tmp/model-work');
    const left = await readdir(workParent).catch((): string[] => []);
    if (left.length > 0) {
      fail(`в ${workParent} остались каталоги: ${left.join(', ')}`);
    }
  } catch (error) {
    if (error instanceof EnvironmentError) {
      fail(`Служба MinIO (адрес ${environment.endpoint}) недоступна или отказала: ${error.message}. Поднимите окружение задачей mise run env-up.`);
    }
    throw error;
  }

  console.log(
    'Проверка «рабочая» Версионирования пройдена: бакет подготовлен, учебная модель сформирована командами, черновик записан в S3, Версия модели 1 опубликована с комплектом, скачанное по манифесту равно рабочему каталогу, повторное открытие получило версию 1 как базовую, созданное удалено.',
  );
}

await main();
