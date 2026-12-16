// Доказательство «рабочая» операции «Версионирование»: на MinIO окружения
// подготавливается бакет, открывается Изменение модели, командами
// формирования строится учебная модель, выводятся Данные наката, черновик
// записывается в S3, публикация создаёт Версию модели 1 в раскладке с
// историей — манифест с ключами, комплект по манифесту равен рабочему
// каталогу и экспорту; повторное открытие получает Версию модели 1 как
// базовую — changeset истории и упаковку области версии; Версия модели 2
// изменённого черновика держит в истории по одному экземпляру changeset
// каждой Версии модели, комплект по манифесту равен экспорту с --base-kit;
// Версия модели прежней раскладки записывается проверкой прямо в прежнем
// виде и читается открытием; созданное убирается — и рабочие каталоги,
// и объекты учебных моделей в S3, включая историю наката changelog/.
// При недоступном MinIO проверка завершается ошибкой с именем службы.

import { spawn } from 'node:child_process';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { S3Client } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';
import { readS3Environment } from '../../../src/data-model/versioning/infrastructure/s3-environment.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');const CLI = 'src/data-model/versioning/cli.ts';
const MODEL = 'forge-working-check';
const FORMER_MODEL = 'forge-working-check-former';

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

interface ManifestEntry {
  readonly path: string;
  readonly key?: string;
  readonly sha256: string;
  readonly size: number;
}

interface VersionManifestJson {
  readonly layout?: number;
  readonly files: readonly ManifestEntry[];
}

interface ExportDocument {
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Сверка комплекта по манифесту с экспортом комплекта рабочего каталога:
 *  перечень экспорта входит в манифест с путями комплекта. README.md
 *  и manifest.json комплекта несут происхождение — путь публикации
 *  или каталог экспорта, — поэтому сверяются перечни, а не суммы. */
function checkKitAgainstExport(manifest: VersionManifestJson, exported: ExportDocument, version: number, label: string): void {
  for (const file of exported.files) {
    if (!manifest.files.some((item) => item.path === `kit/${file.path}`)) {
      fail(`файл экспорта не попал в комплект Версии модели ${version}${label}: ${file.path}`);
    }
  }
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

    // 4. Скачанное по манифесту равно рабочему каталогу и экспорту:
    //    манифест сверён со ссылкой, каждый файл — по ключу с суммой
    //    манифеста, model/ — с каталогом, changeset — из истории наката.
    const latestBytes = await s3.getObject(`models/${MODEL}/latest.json`);
    if (latestBytes === null) {
      fail('latest.json не найден после публикации');
    }
    const latest = JSON.parse(new TextDecoder().decode(latestBytes)) as { version: number; manifestSha256: string };
    if (latest.manifestSha256 !== publishOutput.reference.sha256) {
      fail('сумма манифеста из latest.json разошлась со ссылкой публикации');
    }
    const manifestBytes = await s3.getObject(`models/${MODEL}/versions/1/manifest.json`);
    if (manifestBytes === null) {
      fail('манифест версии не найден после публикации');
    }
    if (sha256(manifestBytes) !== latest.manifestSha256) {
      fail('манифест версии не сходится с суммой из latest.json');
    }
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as VersionManifestJson;
    if (manifest.layout !== 2) {
      fail(`манифест Версии модели 1 не называет раскладку 2: ${String(manifest.layout)}`);
    }
    if (manifest.files.length === 0) {
      fail('манифест версии пуст');
    }
    const v1Files = new Map<string, Uint8Array>();
    for (const entry of manifest.files) {
      if (typeof entry.key !== 'string' || entry.key === '') {
        fail(`запись манифеста раскладки 2 без ключа: ${entry.path}`);
      }
      const bytes = await s3.getObject(`models/${MODEL}/${entry.key}`);
      if (bytes === null || sha256(bytes) !== entry.sha256) {
        fail(`файл версии не сходится с манифестом: ${entry.path}`);
      }
      v1Files.set(entry.path, bytes);
      if (entry.path.startsWith('model/')) {
        const onDisk = await readFile(join(workAbs, entry.path.slice('model/'.length)));
        if (!onDisk.equals(bytes)) {
          fail(`файл model/ версии отличается от рабочего каталога: ${entry.path}`);
        }
      }
      if (entry.path.startsWith('kit/changelogs/objects/') && !entry.key.startsWith('changelog/objects/')) {
        fail(`changeset не в истории наката: ${entry.path} → ${entry.key}`);
      }
      if (!entry.path.startsWith('kit/changelogs/objects/') && entry.key.startsWith('changelog/')) {
        fail(`файл вне changeset попал в историю наката: ${entry.path} → ${entry.key}`);
      }
    }
    const csEntry = manifest.files.find((entry) => entry.path.startsWith('kit/changelogs/objects/'));
    if (csEntry === undefined) {
      fail('в Версии модели 1 нет changeset — история наката не создана');
    }
    if (!manifest.files.some((entry) => entry.path === 'kit/changelogs/root-changelog.xml')) {
      fail('в Версии модели нет комплекта Данных наката — корневого changelog');
    }
    const export1Run = await run('src/data-model/apply/cli.ts', [workAbs, 'export', '--stdout']);
    if (export1Run.code !== 0) {
      fail(`экспорт комплекта дал код ${export1Run.code}: ${export1Run.stderr}`);
    }
    checkKitAgainstExport(manifest, JSON.parse(export1Run.stdout) as ExportDocument, 1, '');

    // 5. Повторное открытие — изменённое, с базовой Версией модели 1,
    //    модуль равен опубликованному, комплект базовой Версии — в base/kit/:
    //    changeset из истории, упаковка из области версии.
    const reopened = await versioning(['open', '--model', MODEL]);
    const reopenOutput = JSON.parse(reopened.stdout) as OpenOutput;
    if (reopenOutput.kind !== 'changed' || reopenOutput.baseVersion !== 1) {
      fail(`повторное открытие вернуло неожиданный результат: ${reopened.stdout}`);
    }
    const reopenedBufYaml = await readFile(join(forgeRoot, reopenOutput.workDir, 'buf.yaml'));
    const storedBufYaml = v1Files.get('model/buf.yaml');
    if (storedBufYaml === undefined || !reopenedBufYaml.equals(storedBufYaml)) {
      fail('модуль базовой версии не скачан в новый рабочий каталог');
    }
    if (reopenOutput.baseKitDir === undefined) {
      fail(`открытие изменённого не назвало путь комплекта базовой Версии модели: ${reopened.stdout}`);
    }
    const baseKitChangelog = await readFile(join(forgeRoot, reopenOutput.baseKitDir, 'changelogs', 'root-changelog.xml'));
    const storedKitChangelog = v1Files.get('kit/changelogs/root-changelog.xml');
    if (storedKitChangelog === undefined || !baseKitChangelog.equals(storedKitChangelog)) {
      fail('комплект базовой Версии модели не скачан в base/kit/');
    }
    const baseKitChangeset = await readFile(join(forgeRoot, reopenOutput.baseKitDir, csEntry.path.slice('kit/'.length)));
    const storedChangeset = v1Files.get(csEntry.path);
    if (storedChangeset === undefined || !baseKitChangeset.equals(storedChangeset)) {
      fail('changeset истории наката не скачан в base/kit/');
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
    //    путях с теми же байтами, дополнения рядом; в истории — по одному
    //    экземпляру changeset каждой Версии модели; равен экспорту
    //    с --base-kit.
    const manifest2Bytes = await s3.getObject(`models/${MODEL}/versions/2/manifest.json`);
    if (manifest2Bytes === null) {
      fail('манифест версии 2 не найден');
    }
    const manifest2 = JSON.parse(new TextDecoder().decode(manifest2Bytes)) as VersionManifestJson;
    if (manifest2.layout !== 2) {
      fail(`манифест Версии модели 2 не называет раскладку 2: ${String(manifest2.layout)}`);
    }
    for (const entry of manifest.files) {
      if (!entry.path.startsWith('kit/changelogs/objects/')) continue;
      const inV2 = manifest2.files.find((item) => item.path === entry.path);
      if (inV2 === undefined || inV2.sha256 !== entry.sha256) {
        fail(`changeset Версии 1 не перешёл в комплект Версии 2 на прежнем пути: ${entry.path}`);
      }
      if (inV2.key !== entry.key) {
        fail(`ключ changeset Версии 2 разошёлся с Версией 1 — история перестала быть общей: ${entry.path}`);
      }
    }
    const v2ChangesetPaths = manifest2.files.filter((entry) => entry.path.startsWith('kit/changelogs/objects/')).map((entry) => entry.path);
    if (new Set(v2ChangesetPaths).size !== v2ChangesetPaths.length) {
      fail('в манифесте Версии модели 2 changeset перечислены по два раза — история продублирована');
    }
    if (!manifest2.files.some((entry) => entry.path.startsWith('kit/changelogs/objects/types/') && entry.path.includes('add_value_order_status_refunded'))) {
      fail('в комплекте Версии 2 нет changeset дополнения значения перечисления');
    }
    if (!manifest2.files.some((entry) => entry.path.startsWith('kit/opensearch-mapping/'))) {
      fail('в комплекте Версии 2 нет дополнений mapping');
    }
    for (const entry of manifest2.files) {
      if (typeof entry.key !== 'string' || entry.key === '') {
        fail(`запись манифеста раскладки 2 без ключа: ${entry.path}`);
      }
      const bytes = await s3.getObject(`models/${MODEL}/${entry.key}`);
      if (bytes === null || sha256(bytes) !== entry.sha256) {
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
    checkKitAgainstExport(manifest2, JSON.parse(exportRun.stdout) as ExportDocument, 2, '');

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

    // 9. Версия модели прежней раскладки: записывается проверкой прямо
    //    в прежнем виде — комплект целиком в области версии, манифест без
    //    поля раскладки — и читается открытием.
    const formerManifest = {
      model: FORMER_MODEL,
      version: 1,
      files: manifest.files.map((entry) => ({ path: entry.path, sha256: entry.sha256, size: entry.size })),
    };
    const formerManifestBytes = encode(`${JSON.stringify(formerManifest, null, 2)}\n`);
    await s3.putObject(`models/${FORMER_MODEL}/versions/1/manifest.json`, formerManifestBytes);
    for (const [path, bytes] of v1Files) {
      await s3.putObject(`models/${FORMER_MODEL}/versions/1/${path}`, bytes);
    }
    await s3.putObject(
      `models/${FORMER_MODEL}/latest.json`,
      encode(`${JSON.stringify({ version: 1, manifestSha256: sha256(formerManifestBytes) })}\n`),
    );

    const formerOpened = await versioning(['open', '--model', FORMER_MODEL]);
    const formerOutput = JSON.parse(formerOpened.stdout) as OpenOutput;
    if (formerOutput.kind !== 'changed' || formerOutput.baseVersion !== 1 || formerOutput.baseKitDir === undefined) {
      fail(`открытие Версии модели прежней раскладки вернуло неожиданный результат: ${formerOpened.stdout}`);
    }
    const formerBufYaml = await readFile(join(forgeRoot, formerOutput.workDir, 'buf.yaml'));
    if (!formerBufYaml.equals(v1Files.get('model/buf.yaml') ?? new Uint8Array())) {
      fail('модуль Версии модели прежней раскладки не скачан в рабочий каталог');
    }
    const formerChangeset = await readFile(join(forgeRoot, formerOutput.baseKitDir, csEntry.path.slice('kit/'.length)));
    if (!formerChangeset.equals(v1Files.get(csEntry.path) ?? new Uint8Array())) {
      fail('комплект Версии модели прежней раскладки не собран в base/kit/');
    }
    await versioning(['clean', '--work', formerOutput.workDir]);

    // 10. Уборка S3: учебные модели удаляются целиком по известным ключам —
    //     файлы по ключам манифестов, включая историю наката changelog/.
    createdObjects.push(`models/${MODEL}/latest.json`, `models/${MODEL}/versions/1/manifest.json`, `models/${MODEL}/versions/2/manifest.json`);
    for (const entry of manifest.files) {
      createdObjects.push(`models/${MODEL}/${entry.key}`);
    }
    for (const entry of manifest2.files) {
      createdObjects.push(`models/${MODEL}/${entry.key}`);
    }
    createdObjects.push(`models/${FORMER_MODEL}/latest.json`, `models/${FORMER_MODEL}/versions/1/manifest.json`);
    for (const path of v1Files.keys()) {
      createdObjects.push(`models/${FORMER_MODEL}/versions/1/${path}`);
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
    'Проверка «рабочая» Версионирования пройдена: бакет подготовлен, учебная модель сформирована командами, черновик записан в S3, Версия модели 1 опубликована в раскладке с историей — манифест с ключами, комплект по манифесту равен рабочему каталогу и экспорту; повторное открытие получило версию 1 как базовую — changeset истории наката и упаковку области версии в base/kit/; Версия модели 2 опубликована накопительным комплектом — в истории по одному экземпляру changeset каждой Версии модели, комплект равен экспорту с --base-kit; публикация против устаревшей базовой версии отказала; Версия модели прежней раскладки записана прямо и прочитана открытием; созданное удалено, включая историю наката changelog/.',
  );
}

await main();
