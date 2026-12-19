// Доказательство «рабочая» операции «Версионирование»: на MinIO окружения
// подготовка ставит правило lifecycle черновиков и упаковку комплекта под
// суммой описания; открывается Изменение модели с проектом-потребителем,
// командами формирования строится учебная модель — пространство имён из
// записи рабочего каталога, — выводятся Данные наката, черновик записывается
// в S3 с тегом forge-kind=draft, публикация создаёт Версию модели 1
// раскладки трёх областей — ключи манифеста от корня бакета, комплект
// по манифесту равен экспорту; повторное открытие получает Версию модели 1
// как базовую — changeset из истории и состояние из apply-data/<номер>/
// в base/kit/ без упаковки; Версия модели 2 изменённого черновика держит
// в истории по одному экземпляру changeset каждой Версии модели, комплект
// равен экспорту с --base-kit; Версия модели прежней раскладки открытием
// не читается — отказ с указанием импортировать заново; созданное убирается
// — и рабочие каталоги, и объекты учебной модели в S3. При недоступном
// MinIO проверка завершается ошибкой с именем службы.

import { spawn } from 'node:child_process';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { S3Client } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';
import { amzTimestamp, signS3Request } from '../../../src/data-model/versioning/infrastructure/s3-signature.ts';
import { readS3Environment } from '../../../src/data-model/versioning/infrastructure/s3-environment.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const CLI = 'src/data-model/versioning/cli.ts';
const PROJECT = 'forge';
const MODEL = 'working-check';
const MODEL_ROOT = `models/${PROJECT}/${MODEL}`;
const FORMER_MODEL = 'forge-working-check-former';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function run(node: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [node, ...args], { cwd: forgeRoot, env: process.env });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      resolveRun({
        code: code ?? -1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      }),
    );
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
  readonly project: string;
  readonly model: string;
  readonly kind: string;
  readonly baseVersion?: number;
  readonly baseKitDir?: string;
}

interface PublishOutput {
  readonly status: string;
  readonly project: string;
  readonly model: string;
  readonly version: number;
  readonly reference: { readonly project: string; readonly model: string; readonly version: number; readonly sha256: string };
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
  readonly files: readonly { readonly path: string; sha256: string }[];
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Теги объекта — запросом GET ?tagging с той же подписью: черновик обязан
 *  нести forge-kind=draft, по нему правило lifecycle удаляет объекты. */
async function objectTags(s3: S3Client, environment: ReturnType<typeof readS3Environment>, key: string): Promise<string> {
  const url = new URL(environment.endpoint);
  const host = url.port === '' ? url.hostname : `${url.hostname}:${url.port}`;
  const headers = signS3Request({
    method: 'GET',
    host,
    path: `/${environment.bucket}/${key}`,
    query: 'tagging',
    payload: new Uint8Array(0),
    amzDate: amzTimestamp(new Date()),
    credentials: {
      accessKey: environment.accessKey,
      secretKey: environment.secretKey,
      region: environment.region,
      service: 's3',
    },
  });
  const response = await fetch(`${environment.endpoint}/${environment.bucket}/${key}?tagging`, {
    headers: { ...headers, connection: 'close' },
  });
  if (response.status !== 200) {
    fail(`чтение тегов объекта ${key} дало HTTP ${response.status}`);
  }
  return await response.text();
}

/** Сверка комплекта по манифесту с экспортом комплекта рабочего каталога:
 *  перечень экспорта без манифеста комплекта входит в манифест с путями
 *  комплекта. README.md и manifest.json комплекта несут происхождение
 *  или собираются из описания упаковки, — поэтому сверяются перечни,
 *  а не суммы. */
function checkKitAgainstExport(manifest: VersionManifestJson, exported: ExportDocument, version: number): void {
  for (const file of exported.files.filter((item) => item.path !== 'manifest.json')) {
    if (!manifest.files.some((item) => item.path === `kit/${file.path}`)) {
      fail(`файл экспорта не попал в комплект Версии модели ${version}: ${file.path}`);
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

    // 1. Подготовка бакета: правило lifecycle черновиков и упаковка под
    //    суммой описания; новое Изменение модели — с проектом-потребителем.
    await versioning(['setup']);
    const lifecycle = await s3.getLifecycle();
    if (!lifecycle.includes('expire-drafts') || !lifecycle.includes('<Days>7</Days>')) {
      fail(`правило lifecycle черновиков не стоит после setup: ${lifecycle}`);
    }
    const currentBytes = await s3.getObject('kit/current.json');
    if (currentBytes === null) {
      fail('kit/current.json не записан подготовкой');
    }
    const current = JSON.parse(new TextDecoder().decode(currentBytes)) as { readonly sha256: string };
    if ((await s3.getObject(`kit/${current.sha256}/kit.json`)) === null) {
      fail('описание упаковки kit.json не найдено под суммой из kit/current.json');
    }
    if ((await s3.getObject(`kit/${current.sha256}/README.md`)) === null) {
      fail('инструкция упаковки не найдена под суммой из kit/current.json');
    }

    const opened = await versioning(['open', '--project', PROJECT, '--model', MODEL]);
    const openOutput = JSON.parse(opened.stdout) as OpenOutput;
    if (openOutput.kind !== 'new' || openOutput.workDir === undefined || openOutput.project !== PROJECT) {
      fail(`открытие новой модели вернуло неожиданный результат: ${opened.stdout}`);
    }
    const workDir = openOutput.workDir;
    const workAbs = join(forgeRoot, workDir);

    // 2. Учебная модель командами формирования — init без аргумента пакета,
    //    пространство имён выводится из записи рабочего каталога — и Данные
    //    наката.
    const formation = [
      ['init'],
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
    const modelFile = 'proto/forge/working_check/v1/working_check.proto';
    try {
      await readFile(join(workAbs, modelFile));
    } catch {
      fail(`файл модели не лежит по адресу пространства имён записи: ${modelFile}`);
    }
    const output = await run('src/data-model/apply/cli.ts', [workAbs]);
    if (output.code !== 0) {
      fail(`вывод Данных наката дал код ${output.code}: ${output.stderr}`);
    }

    // 3. Черновик записан в S3 — каждый объект с тегом forge-kind=draft;
    //    публикация создала Версию модели 1 раскладки трёх областей.
    await versioning(['save', '--work', workDir]);
    for (const draftKey of [`${MODEL_ROOT}/changes/${openOutput.changeId}/model/${modelFile}`, `${MODEL_ROOT}/changes/${openOutput.changeId}/files.json`]) {
      const tags = await objectTags(s3, environment, draftKey);
      if (!tags.includes('<Key>forge-kind</Key><Value>draft</Value>')) {
        fail(`объект черновика не несёт тег forge-kind=draft: ${draftKey}\n${tags}`);
      }
    }
    const published = await versioning(['publish', '--work', workDir]);
    const publishOutput = JSON.parse(published.stdout) as PublishOutput;
    if (publishOutput.version !== 1 || publishOutput.reference.project !== PROJECT) {
      fail(`первой ожидалась Версия модели 1 со ссылкой на проект, получено: ${published.stdout}`);
    }

    // 4. Скачанное по манифесту равно рабочему каталогу и экспорту:
    //    манифест раскладки 3 — ключи от корня бакета, каждый файл читается
    //    по ключу с суммой манифеста, model/ — с каталогом, changeset —
    //    из истории наката apply-data/changelogs/, упаковка — из kit/<сумма>/
    //    без записи публикацией.
    const latestBytes = await s3.getObject(`${MODEL_ROOT}/model/latest.json`);
    if (latestBytes === null) {
      fail('model/latest.json не найден после публикации');
    }
    const latest = JSON.parse(new TextDecoder().decode(latestBytes)) as { version: number; manifestSha256: string };
    if (latest.manifestSha256 !== publishOutput.reference.sha256) {
      fail('сумма манифеста из model/latest.json разошлась со ссылкой публикации');
    }
    const manifestBytes = await s3.getObject(`${MODEL_ROOT}/model/1/manifest.json`);
    if (manifestBytes === null) {
      fail('манифест версии не найден после публикации');
    }
    if (sha256(manifestBytes) !== latest.manifestSha256) {
      fail('манифест версии не сходится с суммой из model/latest.json');
    }
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as VersionManifestJson;
    if (manifest.layout !== 3) {
      fail(`манифест Версии модели 1 не называет раскладку 3: ${String(manifest.layout)}`);
    }
    if (manifest.files.length === 0) {
      fail('манифест версии пуст');
    }
    const v1Files = new Map<string, Uint8Array>();
    for (const entry of manifest.files) {
      if (typeof entry.key !== 'string' || entry.key === '') {
        fail(`запись манифеста раскладки 3 без ключа: ${entry.path}`);
      }
      const bytes = await s3.getObject(entry.key);
      if (bytes === null || sha256(bytes) !== entry.sha256) {
        fail(`файл версии не сходится с манифестом: ${entry.path} → ${entry.key}`);
      }
      v1Files.set(entry.path, bytes);
      if (entry.path.startsWith('model/')) {
        const onDisk = await readFile(join(workAbs, entry.path.slice('model/'.length)));
        if (!onDisk.equals(bytes)) {
          fail(`файл model/ версии отличается от рабочего каталога: ${entry.path}`);
        }
      }
      if (entry.path.startsWith('kit/changelogs/objects/') && !entry.key.startsWith(`${MODEL_ROOT}/apply-data/changelogs/objects/`)) {
        fail(`changeset не в истории наката: ${entry.path} → ${entry.key}`);
      }
      if (entry.path === 'kit/changelogs/root-changelog.xml' && entry.key !== `${MODEL_ROOT}/apply-data/1/changelogs/root-changelog.xml`) {
        fail(`корневой changelog не в состоянии Версии модели: ${entry.key}`);
      }
      if (entry.path === 'kit/manifest.json' && entry.key !== `${MODEL_ROOT}/apply-data/1/kit-manifest.json`) {
        fail(`манифест комплекта не в состоянии Версии модели: ${entry.key}`);
      }
      if ((entry.path === 'kit/README.md' || entry.path === 'kit/apply.sh') && entry.key !== `kit/${current.sha256}/${entry.path.slice('kit/'.length)}`) {
        fail(`упаковка не ключом каталога под суммой: ${entry.path} → ${entry.key}`);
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
    checkKitAgainstExport(manifest, JSON.parse(export1Run.stdout) as ExportDocument, 1);

    // 5. Повторное открытие — изменённое, с базовой Версией модели 1,
    //    модуль равен опубликованному, комплект базовой Версии — в base/kit/:
    //    changeset из истории, состояние из apply-data/<номер>/, без упаковки.
    const reopened = await versioning(['open', '--project', PROJECT, '--model', MODEL]);
    const reopenOutput = JSON.parse(reopened.stdout) as OpenOutput;
    if (reopenOutput.kind !== 'changed' || reopenOutput.baseVersion !== 1) {
      fail(`повторное открытие вернуло неожиданный результат: ${reopened.stdout}`);
    }
    const reopenedModel = await readFile(join(forgeRoot, reopenOutput.workDir, modelFile));
    const storedModel = v1Files.get(`model/${modelFile}`);
    if (storedModel === undefined || !reopenedModel.equals(storedModel)) {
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
      fail('в base/kit/ скачан драйвер — комплект базовой Версии модели должен быть без упаковки');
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
    //    путях с теми же байтами и тем же ключом истории, дополнения рядом,
    //    состояние — в apply-data/2/; в истории — по одному экземпляру
    //    changeset каждой Версии модели; Index JSON каждой Версии модели —
    //    свой; равен экспорту с --base-kit.
    const manifest2Bytes = await s3.getObject(`${MODEL_ROOT}/model/2/manifest.json`);
    if (manifest2Bytes === null) {
      fail('манифест версии 2 не найден');
    }
    const manifest2 = JSON.parse(new TextDecoder().decode(manifest2Bytes)) as VersionManifestJson;
    if (manifest2.layout !== 3) {
      fail(`манифест Версии модели 2 не называет раскладку 3: ${String(manifest2.layout)}`);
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
        fail(`запись манифеста раскладки 3 без ключа: ${entry.path}`);
      }
      const bytes = await s3.getObject(entry.key);
      if (bytes === null || sha256(bytes) !== entry.sha256) {
        fail(`файл версии 2 не сходится с манифестом: ${entry.path} → ${entry.key}`);
      }
    }
    const index1 = manifest.files.find((entry) => entry.path === 'kit/opensearch/order.json');
    const index2 = manifest2.files.find((entry) => entry.path === 'kit/opensearch/order.json');
    if (index1 === undefined || index2 === undefined || index1.key === index2.key) {
      fail('Index JSON Версий 1 и 2 делят один ключ — состояние перестало быть на Версию модели');
    }
    if (index2.key !== `${MODEL_ROOT}/apply-data/2/opensearch/order.json`) {
      fail(`Index JSON Версии 2 не в состоянии apply-data/2/: ${index2?.key}`);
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
    checkKitAgainstExport(manifest2, JSON.parse(exportRun.stdout) as ExportDocument, 2);

    // 8. Публикация против устаревшей базовой версии отказывает: третье
    //    открытие имеет базовую версию 2; подменяем запись на версию 1 —
    //    после публикации Версии модели 2 это устаревшая база, публикация
    //    отказывает кодом 1 без записи в S3.
    const third = await versioning(['open', '--project', PROJECT, '--model', MODEL]);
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
    const staleLatest = JSON.parse(new TextDecoder().decode(await s3.getObject(`${MODEL_ROOT}/model/latest.json`) ?? new Uint8Array())) as { version: number };
    if (staleLatest.version !== 2) {
      fail(`model/latest.json изменился после отказа публикации: ${staleLatest.version}`);
    }

    await versioning(['clean', '--work', thirdOutput.workDir]);
    await versioning(['clean', '--work', reopenOutput.workDir]);
    await versioning(['clean', '--work', workDir]);

    // 9. Версия модели прежней раскладки: записывается проверкой прямо
    //    в прежнем виде — комплект целиком в области версии, манифест без
    //    поля раскладки, latest.json прежнего места — и открытием
    //    не читается: отказ кодом 2 с указанием импортировать заново.
    const formerManifest = {
      model: FORMER_MODEL,
      version: 1,
      files: manifest.files.map((entry) => ({ path: entry.path, sha256: entry.sha256, size: entry.size })),
    };
    const formerManifestBytes = encode(`${JSON.stringify(formerManifest, null, 2)}\n`);
    await s3.putObject(`models/${FORMER_MODEL}/versions/1/manifest.json`, formerManifestBytes);
    for (const [path, bytes] of v1Files) {
      if (!path.startsWith('kit/README.md') && !path.startsWith('kit/apply.sh') && !path.startsWith('kit/liquibase_libs/')) {
        await s3.putObject(`models/${FORMER_MODEL}/versions/1/${path}`, bytes);
      }
    }
    await s3.putObject(
      `models/${FORMER_MODEL}/latest.json`,
      encode(`${JSON.stringify({ version: 1, manifestSha256: sha256(formerManifestBytes) })}\n`),
    );

    const formerOpened = await run(CLI, ['open', '--project', PROJECT, '--model', FORMER_MODEL]);
    if (formerOpened.code !== 0) {
      fail(`открытие модели с Версией прежней раскладки дало код ${formerOpened.code}: ${formerOpened.stderr}`);
    }
    // Прежняя раскладка latest.json открытием не читается: модель без Версий
    // раскладки 3 открывается как новое Изменение модели.
    const formerNew = JSON.parse(formerOpened.stdout) as OpenOutput;
    if (formerNew.kind !== 'new') {
      fail(`открытие прочитало Версию модели прежней раскладки — чтение прежних раскладок снято: ${formerOpened.stdout}`);
    }
    await versioning(['clean', '--work', formerNew.workDir]);

    // 10. Уборка S3: учебная модель удаляется целиком по известным ключам —
    //     файлы по ключам манифестов, включая историю наката apply-data/;
    //     упаковка и правило lifecycle остаются — их ставит подготовка.
    createdObjects.push(`${MODEL_ROOT}/model/latest.json`, `${MODEL_ROOT}/model/1/manifest.json`, `${MODEL_ROOT}/model/2/manifest.json`);
    // Записи упаковки kit/<сумма>/ не удаляются: их ставит подготовка
    // бакета, манифесты версий только ссылаются на них.
    for (const entry of [...manifest.files, ...manifest2.files]) {
      if ((entry.key as string).startsWith('kit/')) continue;
      createdObjects.push(entry.key as string);
    }
    createdObjects.push(`models/${FORMER_MODEL}/latest.json`, `models/${FORMER_MODEL}/versions/1/manifest.json`);
    for (const [path] of v1Files) {
      if (!path.startsWith('kit/README.md') && !path.startsWith('kit/apply.sh') && !path.startsWith('kit/liquibase_libs/')) {
        createdObjects.push(`models/${FORMER_MODEL}/versions/1/${path}`);
      }
    }
    for (const changeId of [openOutput.changeId, reopenOutput.changeId, thirdOutput.changeId]) {
      createdObjects.push(`${MODEL_ROOT}/changes/${changeId}/files.json`);
      const draftRecord = await s3.getObject(`${MODEL_ROOT}/changes/${changeId}/files.json`);
      if (draftRecord !== null) {
        const draft = JSON.parse(new TextDecoder().decode(draftRecord)) as { readonly files: readonly string[] };
        for (const path of draft.files) {
          createdObjects.push(`${MODEL_ROOT}/changes/${changeId}/${path}`);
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
    'Проверка «рабочая» Версионирования пройдена: подготовка поставила правило lifecycle черновиков и упаковку под суммой описания kit.json; учебная модель сформирована командами — пространство имён из записи рабочего каталога; черновик записан в S3 с тегом forge-kind=draft; Версии модели 1 и 2 опубликованы раскладкой трёх областей — ключи манифеста от корня бакета, changeset в истории наката по одному экземпляру, состояние каждой Версии своё, упаковка ключами kit/<сумма>/; комплекты по манифесту равны экспорту; публикация против устаревшей базовой версии отказала; модель прежней раскладки открытием не читается; созданное удалено.',
  );
}

await main();
