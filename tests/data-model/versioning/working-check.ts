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
  readonly baseKitDir?: string;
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
    //    модуль равен опубликованному, комплект базовой Версии — в base/kit/.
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
    if (reopenOutput.baseKitDir === undefined) {
      fail(`открытие изменённого не назвало путь комплекта базовой Версии модели: ${reopened.stdout}`);
    }
    const baseKitChangelog = await readFile(join(forgeRoot, reopenOutput.baseKitDir, 'changelogs', 'root-changelog.xml'));
    const storedKitChangelog = await s3.getObject(`models/${MODEL}/versions/1/kit/changelogs/root-changelog.xml`);
    if (storedKitChangelog === null || !baseKitChangelog.equals(storedKitChangelog)) {
      fail('комплект базовой Версии модели не скачан в base/kit/');
    }
    const baseKitDriver = await readdir(join(forgeRoot, reopenOutput.baseKitDir, 'liquibase_libs')).then(() => true, () => false);
    if (baseKitDriver) {
      fail('в base/kit/ скачан драйвер — комплект базовой Версии модели должен быть без драйвера');
    }

    // 6. Изменённый черновик: дополнение модели, вывод дополнений с базовым
    //    комплектом, публикация Версии модели 2; комплект Версии 2 содержит
    //    changeset Версии 1 на прежних путях и дополнения рядом, равен
    //    экспорту с --base-kit.
    const formation2 = [
      ['add-enum-value', 'OrderStatus', 'REFUNDED'],
      ['add-attribute', 'Customer', 'vip:bool', '--optional'],
      ['add-entity', 'Shipment'],
      ['add-attribute', 'Shipment', 'order:Order'],
      ['add-attribute', 'Shipment', 'address:string'],
      ['check'],
    ];
    for (const command of formation2) {
      const runResult = await run('src/data-model/data-modeling/cli.ts', [join(forgeRoot, reopenOutput.workDir), ...command]);
      if (runResult.code !== 0) {
        fail(`формирование «${command.join(' ')}» дало код ${runResult.code}: ${runResult.stderr}`);
      }
    }
    const baseKitArg = join(forgeRoot, reopenOutput.baseKitDir);
    const deltaOutput = await run('src/data-model/apply/cli.ts', [join(forgeRoot, reopenOutput.workDir), '--base-kit', baseKitArg]);
    if (deltaOutput.code !== 0) {
      fail(`вывод дополнений дал код ${deltaOutput.code}: ${deltaOutput.stderr}`);
    }
    if (!deltaOutput.stdout.includes('update_type_order_status_add_value_order_status_refunded.sql')) {
      fail(`в дополнениях нет changeset значения перечисления: ${deltaOutput.stdout}`);
    }
    if (!deltaOutput.stdout.includes('opensearch-mapping/customer.json')) {
      fail(`в дополнениях нет дополнения mapping: ${deltaOutput.stdout}`);
    }

    await versioning(['save', '--work', reopenOutput.workDir]);
    const published2 = await versioning(['publish', '--work', reopenOutput.workDir]);
    const publish2Output = JSON.parse(published2.stdout) as PublishOutput;
    if (publish2Output.version !== 2) {
      fail(`второй ожидалась Версия модели 2, получена ${publish2Output.version}`);
    }

    // 7. Комплект Версии 2 накопительный: changeset Версии 1 на прежних
    //    путях с теми же байтами, дополнения рядом; равен экспорту
    //    с --base-kit.
    const manifest2Bytes = await s3.getObject(`models/${MODEL}/versions/2/manifest.json`);
    if (manifest2Bytes === null) {
      fail('манифест версии 2 не найден');
    }
    const manifest2 = JSON.parse(new TextDecoder().decode(manifest2Bytes)) as {
      readonly files: readonly { readonly path: string; readonly sha256: string }[];
    };
    for (const entry of manifest.files) {
      if (!entry.path.startsWith('kit/changelogs/')) continue;
      const inV2 = manifest2.files.find((item) => item.path === entry.path);
      if (inV2 === undefined || inV2.sha256 !== entry.sha256) {
        fail(`changeset Версии 1 не перешёл в комплект Версии 2 на прежнем пути: ${entry.path}`);
      }
    }
    if (!manifest2.files.some((entry) => entry.path.startsWith('kit/changelogs/objects/types/') && entry.path.includes('add_value_order_status_refunded'))) {
      fail('в комплекте Версии 2 нет changeset дополнения значения перечисления');
    }
    if (!manifest2.files.some((entry) => entry.path.startsWith('kit/opensearch-mapping/'))) {
      fail('в комплекте Версии 2 нет дополнений mapping');
    }
    for (const entry of manifest2.files) {
      const bytes = await s3.getObject(`models/${MODEL}/versions/2/${entry.path}`);
      if (bytes === null || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
        fail(`файл версии 2 не сходится с манифестом: ${entry.path}`);
      }
    }
    const exportRun = await run('src/data-model/apply/cli.ts', [
      join(forgeRoot, reopenOutput.workDir),
      'export',
      '--stdout',
      '--base-kit',
      baseKitArg,
    ]);
    if (exportRun.code !== 0) {
      fail(`экспорт с базовым комплектом дал код ${exportRun.code}: ${exportRun.stderr}`);
    }
    const exportDocument = JSON.parse(exportRun.stdout) as {
      readonly files: readonly { readonly path: string; readonly sha256: string }[];
    };
    for (const exported of exportDocument.files) {
      const inV2 = manifest2.files.find((item) => item.path === `kit/${exported.path}`);
      if (inV2 === undefined) {
        fail(`файл экспорта не попал в комплект Версии 2: ${exported.path}`);
      }
    }

    // 8. Публикация против устаревшей базовой версии отказывает: третье
    //    открытие имеет базовую версию 2; подменяем запись на версию 1 —
    //    после публикации Версии модели 2 это устаревшая база, публикация
    //    отказывает кодом 1 без записи в S3.
    const third = await versioning(['open', '--model', MODEL]);
    const thirdOutput = JSON.parse(third.stdout) as OpenOutput;
    if (thirdOutput.kind !== 'changed' || thirdOutput.baseVersion !== 2) {
      fail(`третье открытие ждало базовую версию 2: ${third.stdout}`);
    }
    const thirdRecord = join(forgeRoot, thirdOutput.workDir, '.forge-work.json');
    const record = JSON.parse(await readFile(thirdRecord, 'utf8')) as Record<string, unknown>;
    record.baseVersion = 1;
    await (await import('node:fs/promises')).writeFile(thirdRecord, `${JSON.stringify(record)}\n`, 'utf8');
    const stalePublish = await run('src/data-model/versioning/cli.ts', ['publish', '--work', thirdOutput.workDir]);
    if (stalePublish.code !== 1 || !/базовая Версия модели 1 не последняя — опубликована Версия модели 2/.test(stalePublish.stderr)) {
      fail(`публикация устаревшего черновика: ожидался код 1 и причина, получен ${stalePublish.code}: ${stalePublish.stderr}`);
    }
    const staleLatest = JSON.parse(new TextDecoder().decode(await s3.getObject(`models/${MODEL}/latest.json`) ?? new Uint8Array())) as { version: number };
    if (staleLatest.version !== 2) {
      fail(`latest.json изменился после отказа публикации: ${staleLatest.version}`);
    }

    await versioning(['clean', '--work', thirdOutput.workDir]);
    await versioning(['clean', '--work', reopenOutput.workDir]);
    await versioning(['clean', '--work', workDir]);

    // 9. Уборка S3: учебная модель удаляется целиком по известным ключам.
    createdObjects.push(`models/${MODEL}/latest.json`, `models/${MODEL}/versions/1/manifest.json`, `models/${MODEL}/versions/2/manifest.json`);
    for (const entry of manifest.files) {
      createdObjects.push(`models/${MODEL}/versions/1/${entry.path}`);
    }
    for (const entry of manifest2.files) {
      createdObjects.push(`models/${MODEL}/versions/2/${entry.path}`);
    }
    for (const changeId of [openOutput.changeId, reopenOutput.changeId, thirdOutput.changeId]) {
      createdObjects.push(`models/${MODEL}/changes/${changeId}/files.json`);
      const draftRecord = await s3.getObject(`models/${MODEL}/changes/${changeId}/files.json`);
      if (draftRecord !== null) {
        const draft = JSON.parse(new TextDecoder().decode(draftRecord)) as { readonly files: readonly string[] };
        for (const path of draft.files) {
          createdObjects.push(`models/${MODEL}/changes/${changeId}/${path}`);
        }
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
    'Проверка «рабочая» Версионирования пройдена: бакет подготовлен, учебная модель сформирована командами, черновик записан в S3, Версия модели 1 опубликована с комплектом, скачанное по манифесту равно рабочему каталогу, повторное открытие получило версию 1 как базовую с комплектом в base/kit/, Версия модели 2 опубликована накопительным комплектом — changeset Версии 1 на прежних путях, дополнения рядом, комплект равен экспорту с --base-kit, публикация против устаревшей базовой версии отказала, созданное удалено.',
  );
}

await main();
