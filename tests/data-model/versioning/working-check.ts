// Доказательство «рабочая» операции «Версионирование» (задача 7.1 изменения
// apply-data-per-project): на MinIO окружения подготовка ставит правило
// lifecycle черновиков и упаковку комплекта под суммой описания; открывается
// Изменение модели с проектом-потребителем, командами формирования строится
// учебная модель — пространство имён из записи рабочего каталога, — выводятся
// Данные наката, черновик записывается в S3 с тегом forge-kind=draft,
// публикация создаёт Версию модели проекта раскладки 5: дерево Liquibase
// одним деревом apply-data/liquibase/changelogs/, индексы в
// apply-data/opensearch/v1/, модуль в model/ без папки версии, манифест
// в корне адреса проекта, model/latest.json нет. Скачанное дерево
// накатывается командой Liquibase на пустую базу. Второе Изменение модели:
// корневой changelog и Index JSON перезаписаны, changeset в дереве в одном
// экземпляре, комплект по манифесту равен экспорту, прежняя ссылка не
// доставляется — сумма манифеста разошлась. Вторая модель проекта открыта
// видом «изменённое» и опубликована: манифест один, пакеты обеих моделей
// в model/, changeset обеих моделей в одном дереве, комплект равен экспорту.
// Публикация против устаревшей базовой суммы отказывает; Модель проекта
// загружается по имени проекта из опубликованной Версии модели: обе модели
// учебного проекта с их Сущностями и Атрибутами, файлы рабочего каталога
// байт в байт равны опубликованным, сумма манифеста в S3 прежняя,
// неопубликованный проект — отказ с адресом, рабочий каталог убран; модель
// прежней раскладки открытием не читается; созданное убирается — и рабочие
// каталоги, и объекты учебной модели в S3. При недоступном MinIO проверка
// завершается ошибкой с именем службы.

import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { S3Client } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';
import { amzTimestamp, signS3Request } from '../../../src/data-model/versioning/infrastructure/s3-signature.ts';
import { readS3Environment } from '../../../src/data-model/versioning/infrastructure/s3-environment.ts';
import { kitPathOf, createProjectModelLoader, ModelAddress } from '../../../src/data-model/versioning/index.ts';
import { commitProjectModel } from '../../../src/data-model/data-modeling/index.ts';
import { dropDatabase, recreateDatabase, requireSecrets, runLiquibaseUpdate } from '../../support/apply-training-project.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const CLI = 'src/data-model/versioning/cli.ts';
const PROJECT = 'forge';
const MODEL = 'working-check';
const SECOND_MODEL = 'working-check-second';
/** Корень адреса проекта — models/forge, без уровня модели. */
const PROJECT_ROOT = `models/${PROJECT}`;
const FORMER_PROJECT = 'forge-former-check';
const FORMER_MODEL = 'working-check-former';
const DATABASE_NAME = 'forge_versioning_check';
/** Каталог скачанного дерева Liquibase — внутри git-ignored .tmp. */
const TREE_DIR = '.tmp/versioning-working/s3-tree';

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
  readonly baseManifestSha256?: string;
  readonly baseKitDir?: string;
}

interface PublishOutput {
  readonly status: string;
  readonly project: string;
  readonly model?: string;
  readonly version: string;
  readonly reference: { readonly project: string; readonly version: string; readonly sha256: string };
}

interface ManifestEntry {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

interface VersionManifestJson {
  readonly layout?: number;
  readonly version?: string;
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

/** Читает манифест в корне адреса проекта и сверяет каждый его файл: сумма
 *  и размер обязаны сойтись; возвращает манифест и его сумму. */
async function readManifestChecked(s3: S3Client, root: string): Promise<{ manifest: VersionManifestJson; manifestSha256: string }> {
  const manifestBytes = await s3.getObject(`${root}/manifest.json`);
  if (manifestBytes === null) {
    fail(`манифест в корне адреса не найден: ${root}/manifest.json`);
  }
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as VersionManifestJson;
  if (manifest.layout !== 5) {
    fail(`манифест не называет раскладку 5: ${String(manifest.layout)}`);
  }
  for (const entry of manifest.files) {
    const bytes = await s3.getObject(entry.path);
    if (bytes === null || sha256(bytes) !== entry.sha256 || bytes.length !== entry.size) {
      fail(`файл Версии модели не сходится с манифестом: ${entry.path}`);
    }
  }
  return { manifest, manifestSha256: sha256(manifestBytes) };
}

/** Скачивает дерево Liquibase Версии модели в каталог — root-changelog.xml
 *  и objects/ рядом, как лежат в S3. */
async function downloadLiquibaseTree(s3: S3Client, root: string, manifest: VersionManifestJson, target: string): Promise<void> {
  await rm(target, { recursive: true, force: true });
  for (const entry of manifest.files) {
    if (!entry.path.startsWith(`${root}/apply-data/liquibase/changelogs/`)) continue;
    const bytes = await s3.getObject(entry.path);
    if (bytes === null) {
      fail(`файл дерева Liquibase не читается: ${entry.path}`);
    }
    const file = join(target, entry.path.slice(`${root}/apply-data/liquibase/changelogs/`.length));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
}

/** Сверка комплекта по манифесту с экспортом комплекта рабочего каталога:
 *  каждый файл экспорта входит в манифест — данные путём от корня бакета
 *  по правилу раскладки, упаковка — путём kit/<сумма>/<файл>; манифест
 *  комплекта собирает мост, README.md — из описания упаковки, поэтому
 *  сверяются перечни, а не суммы. */
function checkKitAgainstExport(address: ModelAddress, manifest: VersionManifestJson, exported: ExportDocument, packagingSha: string): void {
  for (const file of exported.files.filter((item) => item.path !== 'manifest.json')) {
    const expectedKey = isPackagingPath(file.path)
      ? `kit/${packagingSha}/${file.path}`
      : kitToStorageKey(address, `kit/${file.path}`);
    if (!manifest.files.some((item) => item.path === expectedKey)) {
      fail(`файл экспорта не попал в комплект Версии модели: ${file.path}`);
    }
  }
}

/** Файл упаковки комплекта: инструкция, сценарий наката и пакеты драйвера. */
function isPackagingPath(path: string): boolean {
  return path === 'README.md' || path === 'apply.sh' || path.startsWith('liquibase_libs/');
}

/** Прямое правило раскладки для путей комплекта — копия storageKeyOf
 *  домена: доказательство не импортирует внутренние файлы операции. */
function kitToStorageKey(address: ModelAddress, path: string): string {
  if (path.startsWith('kit/changelogs/')) {
    return `${address.root}/apply-data/liquibase/changelogs/${path.slice('kit/changelogs/'.length)}`;
  }
  if (path.startsWith('kit/opensearch-mapping/')) {
    return `${address.root}/apply-data/opensearch/v1/mapping/${path.slice('kit/opensearch-mapping/'.length)}`;
  }
  if (path.startsWith('kit/opensearch/')) {
    return `${address.root}/apply-data/opensearch/v1/${path.slice('kit/opensearch/'.length)}`;
  }
  return path;
}

async function main(): Promise<void> {
  requireSecrets();
  const environment = readS3Environment(process.env);
  const s3 = new S3Client(environment);
  const address = ModelAddress.from(PROJECT);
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
    //    публикация создала Версию модели раскладки 5.
    await versioning(['save', '--work', workDir]);
    for (const draftKey of [`${PROJECT_ROOT}/changes/${openOutput.changeId}/model/${modelFile}`, `${PROJECT_ROOT}/changes/${openOutput.changeId}/files.json`]) {
      const tags = await objectTags(s3, environment, draftKey);
      if (!tags.includes('<Key>forge-kind</Key><Value>draft</Value>')) {
        fail(`объект черновика не несёт тег forge-kind=draft: ${draftKey}\n${tags}`);
      }
    }
    const published = await versioning(['publish', '--work', workDir]);
    const publishOutput = JSON.parse(published.stdout) as PublishOutput;
    if (publishOutput.version !== 'v1' || publishOutput.reference.project !== PROJECT || publishOutput.reference.sha256 === '') {
      fail(`ожидалась публикация с версией v1 и ссылкой на проект, получено: ${published.stdout}`);
    }

    // 4. Дерево раскладки 5: манифест в корне адреса проекта, дерево Liquibase
    //    одним деревом, индексы в opensearch/v1/, модуль в model/ без папки
    //    версии, model/latest.json нет.
    const { manifest, manifestSha256 } = await readManifestChecked(s3, PROJECT_ROOT);
    if (manifestSha256 !== publishOutput.reference.sha256) {
      fail('сумма манифеста в корне адреса разошлась со ссылкой публикации');
    }
    if (manifest.version !== 'v1') {
      fail(`манифест не называет версию v1: ${String(manifest.version)}`);
    }
    if ((await s3.getObject(`${PROJECT_ROOT}/model/latest.json`)) !== null) {
      fail('model/latest.json записан — раскладки 5 его не пишет');
    }
    for (const entry of manifest.files) {
      if (entry.path.startsWith(`${PROJECT_ROOT}/model/`) && /\/model\/v?\d+\//.test(entry.path)) {
        fail(`у модуля модели появилась папка версии: ${entry.path}`);
      }
      // Каждая запись — путь от корня бакета: область модели или упаковка
      // kit/<сумма>/; путей материала комплекта (kit/changelogs/…) в манифесте
      // нет — у файла одно имя.
      if (!entry.path.startsWith(`${PROJECT_ROOT}/`) && !/^kit\/[0-9a-f]{64}\//.test(entry.path)) {
        fail(`запись манифеста не путём от корня бакета: ${entry.path}`);
      }
      if (entry.path.startsWith(`${PROJECT_ROOT}/model/`)) {
        const onDisk = await readFile(join(workAbs, entry.path.slice(`${PROJECT_ROOT}/model/`.length)));
        const bytes = await s3.getObject(entry.path);
        if (bytes === null || !onDisk.equals(bytes)) {
          fail(`файл model/ Версии модели отличается от рабочего каталога: ${entry.path}`);
        }
      }
    }
    const csEntry = manifest.files.find((entry) => entry.path.startsWith(`${PROJECT_ROOT}/apply-data/liquibase/changelogs/objects/`));
    if (csEntry === undefined) {
      fail('в Версии модели нет changeset — дерево Liquibase не создано');
    }
    if (!manifest.files.some((entry) => entry.path === `${PROJECT_ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`)) {
      fail('в дереве Liquibase нет корневого changelog рядом с objects/');
    }
    if (!manifest.files.some((entry) => entry.path === `${PROJECT_ROOT}/apply-data/opensearch/v1/order.json`)) {
      fail('в Версии модели нет Index JSON в opensearch/v1/');
    }
    const export1Run = await run('src/data-model/apply/cli.ts', [workAbs, 'export', '--stdout']);
    if (export1Run.code !== 0) {
      fail(`экспорт комплекта дал код ${export1Run.code}: ${export1Run.stderr}`);
    }
    checkKitAgainstExport(address, manifest, JSON.parse(export1Run.stdout) as ExportDocument, current.sha256);

    // 5. Накат скачанного дерева командой Liquibase на пустую базу: дерево
    //    в S3 само работает — корень и objects/ рядом.
    await downloadLiquibaseTree(s3, PROJECT_ROOT, manifest, join(forgeRoot, TREE_DIR, 'changelogs'));
    await recreateDatabase(DATABASE_NAME);
    const treeUpdate = await runLiquibaseUpdate(join(forgeRoot, TREE_DIR, 'changelogs', 'root-changelog.xml'), DATABASE_NAME);
    if (treeUpdate !== 0) {
      fail('накат скачанного дерева Liquibase на пустую базу не прошёл');
    }
    await dropDatabase(DATABASE_NAME);

    // 6. Повторное открытие — изменённое, с суммой манифеста базовой Версии
    //    модели, модуль равен опубликованному, комплект — в base/kit/.
    const reopened = await versioning(['open', '--project', PROJECT, '--model', MODEL]);
    const reopenOutput = JSON.parse(reopened.stdout) as OpenOutput;
    if (reopenOutput.kind !== 'changed' || reopenOutput.baseManifestSha256 !== manifestSha256) {
      fail(`повторное открытие вернуло неожиданный результат: ${reopened.stdout}`);
    }
    const reopenedModel = await readFile(join(forgeRoot, reopenOutput.workDir, modelFile));
    const storedModel = await s3.getObject(`${PROJECT_ROOT}/model/${modelFile}`);
    if (storedModel === null || !reopenedModel.equals(storedModel)) {
      fail('модуль базовой Версии модели не скачан в новый рабочий каталог');
    }
    if (reopenOutput.baseKitDir === undefined) {
      fail(`открытие изменённого не назвало путь комплекта базовой Версии модели: ${reopened.stdout}`);
    }
    const baseKitChangelog = await readFile(join(forgeRoot, reopenOutput.baseKitDir, 'changelogs', 'root-changelog.xml'));
    const storedKitChangelog = await s3.getObject(`${PROJECT_ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`);
    if (storedKitChangelog === null || !baseKitChangelog.equals(storedKitChangelog)) {
      fail('комплект базовой Версии модели не скачан в base/kit/');
    }
    const baseKitChangeset = await readFile(join(forgeRoot, reopenOutput.baseKitDir, csEntry.path.slice(`${PROJECT_ROOT}/apply-data/liquibase/`.length)));
    const storedChangeset = await s3.getObject(csEntry.path);
    if (storedChangeset === null || !baseKitChangeset.equals(storedChangeset)) {
      fail('changeset дерева Liquibase не скачан в base/kit/');
    }
    const baseKitDriver = await readdir(join(forgeRoot, reopenOutput.baseKitDir, 'liquibase_libs')).then(() => true, () => false);
    if (baseKitDriver) {
      fail('в base/kit/ скачан драйвер — комплект базовой Версии модели должен быть без упаковки');
    }

    // 7. Изменённый черновик: дополнение модели, вывод дополнений с базовым
    //    комплектом, публикация заменяет действующую Версию модели.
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
    if (publish2Output.version !== 'v1') {
      fail(`ожидалась версия v1, получена ${String(publish2Output.version)}`);
    }
    if (publish2Output.reference.sha256 === publishOutput.reference.sha256) {
      fail('ссылка второй публикации равна первой — Версия модели не заменилась');
    }

    // 8. Вторая публикация: корневой changelog и Index JSON перезаписаны,
    //    changeset в дереве в одном экземпляре, комплект равен экспорту,
    //    прежняя ссылка не доставляется — сумма манифеста разошлась.
    const second = await readManifestChecked(s3, PROJECT_ROOT);
    const manifest2 = second.manifest;
    const changelog2 = await s3.getObject(`${PROJECT_ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`);
    if (changelog2 === null || !Buffer.from(changelog2).equals(await readFile(join(forgeRoot, reopenOutput.workDir, 'apply-data', 'changelogs', 'root-changelog.xml')))) {
      fail('корневой changelog не перезаписан публикацией дополнений');
    }
    const index2 = await s3.getObject(`${PROJECT_ROOT}/apply-data/opensearch/v1/order.json`);
    const indexOnDisk = await readFile(join(forgeRoot, reopenOutput.workDir, 'apply-data', 'opensearch', 'order.json'));
    if (index2 === null || !Buffer.from(index2).equals(indexOnDisk)) {
      fail('Index JSON не перезаписан публикацией дополнений');
    }
    const treeObjects = manifest2.files
      .filter((entry) => entry.path.startsWith(`${PROJECT_ROOT}/apply-data/liquibase/changelogs/objects/`))
      .map((entry) => entry.path);
    if (new Set(treeObjects).size !== treeObjects.length) {
      fail('в манифесте changeset перечислены по два раза — дерево продублировано');
    }
    for (const entry of manifest.files) {
      if (!entry.path.startsWith(`${PROJECT_ROOT}/apply-data/liquibase/changelogs/objects/`)) continue;
      const inV2 = manifest2.files.find((item) => item.path === entry.path);
      if (inV2 === undefined || inV2.sha256 !== entry.sha256) {
        fail(`changeset первой публикации не перешёл в дерево на прежнем пути: ${entry.path}`);
      }
    }
    if (!manifest2.files.some((entry) => entry.path.startsWith(`${PROJECT_ROOT}/apply-data/opensearch/v1/mapping/`))) {
      fail('в Версии модели нет дополнений mapping');
    }
    if (!manifest2.files.some((entry) => entry.path.includes('add_value_order_status_refunded'))) {
      fail('в дереве нет changeset дополнения значения перечисления');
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
    checkKitAgainstExport(address, manifest2, JSON.parse(exportRun.stdout) as ExportDocument, current.sha256);
    // Прежняя ссылка не доставляется: её сумма манифеста разошлась
    // с манифестом в корне адреса.
    if (publishOutput.reference.sha256 === second.manifestSha256) {
      fail('сумма манифеста не изменилась — прежняя ссылка доставлялась бы');
    }

    // 9. Публикация против устаревшей базовой суммы отказывает: третье
    //    открытие имеет действующую сумму; подменяем запись на прежнюю —
    //    публикация отказывает кодом 1 без записи в S3.
    const third = await versioning(['open', '--project', PROJECT, '--model', MODEL]);
    const thirdOutput = JSON.parse(third.stdout) as OpenOutput;
    if (thirdOutput.kind !== 'changed' || thirdOutput.baseManifestSha256 !== second.manifestSha256) {
      fail(`третье открытие ждало действующую сумму манифеста: ${third.stdout}`);
    }
    const thirdRecord = join(forgeRoot, thirdOutput.workDir, '.forge-work.json');
    const record = JSON.parse(await readFile(thirdRecord, 'utf8')) as Record<string, unknown>;
    record.baseManifestSha256 = manifestSha256;
    await writeFile(thirdRecord, `${JSON.stringify(record)}\n`, 'utf8');
    const stalePublish = await run('src/data-model/versioning/cli.ts', ['publish', '--work', thirdOutput.workDir]);
    if (stalePublish.code !== 1 || !/базовая Версия модели не последняя/.test(stalePublish.stderr)) {
      fail(`публикация устаревшего черновика: ожидался код 1 и причина, получен ${stalePublish.code}: ${stalePublish.stderr}`);
    }
    const staleManifest = await s3.getObject(`${PROJECT_ROOT}/manifest.json`);
    if (staleManifest === null || sha256(staleManifest) !== second.manifestSha256) {
      fail('манифест изменился после отказа публикации');
    }

    await versioning(['clean', '--work', thirdOutput.workDir]);
    await versioning(['clean', '--work', reopenOutput.workDir]);
    await versioning(['clean', '--work', workDir]);

    // 10. Вторая модель проекта: открыта видом «изменённое» — проект
    //     опубликован, — файл её пакета создаёт формирование; публикация
    //     дописывает её changeset в то же дерево: манифест в адресе проекта
    //     один, пакеты обеих моделей в model/, changeset обеих моделей —
    //     в одном дереве, комплект по манифесту равен экспорту.
    const secondModelFile = 'proto/forge/working_check_second/v1/working_check_second.proto';
    const secondOpened = await versioning(['open', '--project', PROJECT, '--model', SECOND_MODEL]);
    const secondOpen = JSON.parse(secondOpened.stdout) as OpenOutput;
    if (secondOpen.kind !== 'changed' || secondOpen.baseManifestSha256 !== second.manifestSha256) {
      fail(`открытие второй модели проекта ждало вид «изменённое» и действующую сумму манифеста: ${secondOpened.stdout}`);
    }
    const secondWorkAbs = join(forgeRoot, secondOpen.workDir);
    const firstPackage = 'proto/forge/working_check/v1/working_check.proto';
    try {
      await readFile(join(secondWorkAbs, firstPackage));
    } catch {
      fail(`открытие второй модели не скачало пакет первой модели: ${firstPackage}`);
    }
    try {
      await readFile(join(secondWorkAbs, secondModelFile));
      fail('файл второй модели уже лежит в рабочем каталоге — открытие не должно его создавать');
    } catch {
      // файла нет — так и должно быть: его создаст формирование
    }
    const secondFormation = [
      ['add-entity', 'Review'],
      ['add-attribute', 'Review', 'text:string'],
      ['check'],
    ];
    for (const command of secondFormation) {
      const runResult = await run('src/data-model/data-modeling/cli.ts', [secondWorkAbs, ...command]);
      if (runResult.code !== 0) {
        fail(`формирование второй модели «${command.join(' ')}» дало код ${runResult.code}: ${runResult.stderr}`);
      }
    }
    const secondKitArg = join(forgeRoot, secondOpen.baseKitDir ?? '');
    const secondDelta = await run('src/data-model/apply/cli.ts', [secondWorkAbs, '--base-kit', secondKitArg]);
    if (secondDelta.code !== 0) {
      fail(`вывод дополнений второй модели дал код ${secondDelta.code}: ${secondDelta.stderr}`);
    }
    await versioning(['save', '--work', secondOpen.workDir]);
    const publishedSecond = await versioning(['publish', '--work', secondOpen.workDir]);
    const publishSecondOutput = JSON.parse(publishedSecond.stdout) as PublishOutput;
    if (publishSecondOutput.version !== 'v1' || publishSecondOutput.reference.project !== PROJECT) {
      fail(`публикация второй модели вернула неожиданный результат: ${publishedSecond.stdout}`);
    }

    const thirdRead = await readManifestChecked(s3, PROJECT_ROOT);
    const manifest3 = thirdRead.manifest;
    if (!manifest3.files.some((entry) => entry.path === `${PROJECT_ROOT}/model/${secondModelFile}`)) {
      fail('пакет второй модели не лежит в model/ проекта');
    }
    if (!manifest3.files.some((entry) => entry.path === `${PROJECT_ROOT}/model/${firstPackage}`)) {
      fail('пакет первой модели исчез из model/ проекта');
    }
    const secondCs = manifest3.files.filter((entry) => entry.path.startsWith(`${PROJECT_ROOT}/apply-data/liquibase/changelogs/objects/`));
    if (new Set(secondCs.map((entry) => entry.path)).size !== secondCs.length) {
      fail('changeset обеих моделей перечислены в манифесте по два раза');
    }
    for (const entry of manifest2.files) {
      if (!entry.path.startsWith(`${PROJECT_ROOT}/apply-data/liquibase/changelogs/objects/`)) continue;
      const kept = manifest3.files.find((item) => item.path === entry.path);
      if (kept === undefined || kept.sha256 !== entry.sha256) {
        fail(`changeset первой модели не сохранён байт-в-байт при публикации второй: ${entry.path}`);
      }
    }
    if (!manifest3.files.some((entry) => entry.path.includes('create_table_review'))) {
      fail('в дереве нет changeset второй модели');
    }
    const changelogRoots3 = manifest3.files.filter((entry) => entry.path === `${PROJECT_ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`);
    if (changelogRoots3.length !== 1) {
      fail('корневой changelog в дереве проекта не один');
    }
    const exportSecond = await run('src/data-model/apply/cli.ts', [secondWorkAbs, 'export', '--stdout', '--base-kit', secondKitArg]);
    if (exportSecond.code !== 0) {
      fail(`экспорт комплекта второй модели дал код ${exportSecond.code}: ${exportSecond.stderr}`);
    }
    checkKitAgainstExport(address, manifest3, JSON.parse(exportSecond.stdout) as ExportDocument, current.sha256);

    await versioning(['clean', '--work', secondOpen.workDir]);

    // 11. Модель проекта: внутренний вызов по имени проекта собирает дерево
    //     из опубликованной Версии модели — обе модели учебного проекта
    //     с их Сущностями и Атрибутами; файлы рабочего каталога байт в байт
    //     равны опубликованным; сумма манифеста в S3 прежняя; неопубликованный
    //     проект — отказ с адресом; рабочий каталог убирает вызвавший.
    const loader = createProjectModelLoader(process.env);
    const projectModelLoaded = await loader.load({ project: PROJECT });
    const projectTree = projectModelLoaded.projectModel;
    const treeModels = projectTree.models.map((model) => model.name).sort();
    if (treeModels.join(',') !== [MODEL, SECOND_MODEL].sort().join(',')) {
      fail(`Модель проекта называет не обе модели учебного проекта: ${treeModels.join(', ')}`);
    }
    if (projectTree.manifestSha256 !== thirdRead.manifestSha256) {
      fail('сумма манифеста дерева разошлась с манифестом в корне адреса проекта');
    }
    for (const entity of [MODEL, SECOND_MODEL]) {
      if (!projectTree.walk().some((node) => node.kind === 'entity' && node.parent !== null && node.parent.name === entity)) {
        fail(`в дереве Модели проекта нет Сущностей модели ${entity}`);
      }
    }
    for (const attributePath of [
      `forge/${MODEL}/Order/status`,
      `forge/${MODEL}/Shipment/address`,
      `forge/${SECOND_MODEL}/Review/text`,
    ]) {
      const node = projectTree.find(attributePath);
      if (node === null || node.kind !== 'attribute') {
        fail(`в дереве Модели проекта нет Атрибута учебной модели: ${attributePath}`);
      }
    }
    for (const entry of manifest3.files) {
      if (!entry.path.startsWith(`${PROJECT_ROOT}/model/`)) continue;
      const onDisk = await readFile(join(forgeRoot, projectModelLoaded.workDir, entry.path.slice(`${PROJECT_ROOT}/model/`.length)));
      const bytes = await s3.getObject(entry.path);
      if (bytes === null || !onDisk.equals(bytes)) {
        fail(`файл рабочего каталога Модели проекта отличается от опубликованного: ${entry.path}`);
      }
    }
    const manifestAfterLoad = await s3.getObject(`${PROJECT_ROOT}/manifest.json`);
    if (manifestAfterLoad === null || sha256(manifestAfterLoad) !== thirdRead.manifestSha256) {
      fail('сумма манифеста в S3 изменилась после загрузки Модели проекта');
    }
    const missingProject = 'forge-project-model-missing';
    try {
      await loader.load({ project: missingProject });
      fail('загрузка неопубликованного проекта прошла — ожидался отказ');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes(missingProject) || !message.includes(`models/${missingProject}`)) {
        fail(`отказ неопубликованного проекта не называет проект и адрес: ${message}`);
      }
    }
    await rm(join(forgeRoot, projectModelLoaded.workDir), { recursive: true, force: true });

    // 12. Commit Модели проекта: дерево с правками — снятый Атрибут, новая
    //     Сущность, снятая модель — фиксируется в файлах рабочего каталога;
    //     модуль после commit проходит Сверку 1, «Получить модели» называет
    //     изменённый и удалённый файлы, «Получить изменения» — записи действий;
    //     сумма манифеста в S3 прежняя; рабочий каталог убирает вызвавший.
    const commitLoaded = await loader.load({ project: PROJECT });
    let commitTree = commitLoaded.projectModel;
    const firstModelPath = `forge/${MODEL}`;
    const removedAttribute = commitTree.remove(`forge/${MODEL}/Order/status`);
    if (!removedAttribute.ok) {
      fail(`снятие Атрибута учебной модели отказало: ${JSON.stringify(removedAttribute.violations)}`);
    }
    commitTree = removedAttribute.projectModel;
    const addedEntity = commitTree.add(`forge/${SECOND_MODEL}`, { kind: 'entity', name: 'Comment' });
    if (!addedEntity.ok) {
      fail(`добавление Сущности учебной модели отказало: ${JSON.stringify(addedEntity.violations)}`);
    }
    commitTree = addedEntity.projectModel;
    const removedModel = commitTree.remove(firstModelPath);
    if (!removedModel.ok) {
      fail(`снятие модели учебного проекта отказало: ${JSON.stringify(removedModel.violations)}`);
    }
    commitTree = removedModel.projectModel;
    const commitWorkAbs = join(forgeRoot, commitLoaded.workDir);
    const committed = await commitProjectModel({ projectModel: commitTree, projectDir: commitWorkAbs });
    if (committed.status !== 'committed') {
      fail(`commit Модели проекта отказал: ${JSON.stringify(committed.refusals)}`);
    }
    const firstCatalogFile = 'proto/forge/working_check/v1/working_check.proto';
    const secondCatalogFile = 'proto/forge/working_check_second/v1/working_check_second.proto';
    if (!committed.updated.some((file) => file.path === secondCatalogFile)) {
      fail(`«Получить модели» не называет изменённый файл: ${JSON.stringify(committed.updated.map((file) => file.path))}`);
    }
    if (!committed.deleted.some((file) => file.path === firstCatalogFile)) {
      fail(`«Получить модели» не называет удалённый файл: ${JSON.stringify(committed.deleted.map((file) => file.path))}`);
    }
    for (const [path, action] of [
      [`forge/${MODEL}/Order/status`, 'удалено'],
      [`forge/${SECOND_MODEL}/Comment`, 'добавлено'],
      [firstModelPath, 'удалено'],
    ] as const) {
      if (!committed.changes.some((entry) => entry.path === path && entry.action === action)) {
        fail(`«Получить изменения» не несёт запись ${action} ${path}`);
      }
    }
    const checkAfterCommit = await run('src/data-model/data-modeling/cli.ts', [commitWorkAbs, 'check']);
    if (checkAfterCommit.code !== 0) {
      fail(`Сверка 1 модуля после commit дала код ${checkAfterCommit.code}: ${checkAfterCommit.stderr}`);
    }
    const manifestAfterCommit = await s3.getObject(`${PROJECT_ROOT}/manifest.json`);
    if (manifestAfterCommit === null || sha256(manifestAfterCommit) !== thirdRead.manifestSha256) {
      fail('сумма манифеста в S3 изменилась после commit Модели проекта');
    }
    await rm(join(forgeRoot, commitLoaded.workDir), { recursive: true, force: true });

    // 13. Версия модели прежней раскладки: записывается проверкой прямо
    //     в прежнем виде — под адресом модели своего проекта, без манифеста
    //     в корне адреса проекта, — и открытием не читается: модель
    //     открывается как новое Изменение модели, прежние объекты не тронуты.
    const formerManifest = {
      model: FORMER_MODEL,
      version: 1,
      layout: 3,
      files: manifest.files.map((entry) => ({ path: kitPathOf(address, entry.path), key: entry.path, sha256: entry.sha256, size: entry.size })),
    };
    const formerManifestBytes = encode(`${JSON.stringify(formerManifest, null, 2)}\n`);
    await s3.putObject(`models/${FORMER_PROJECT}/${FORMER_MODEL}/model/1/manifest.json`, formerManifestBytes);
    await s3.putObject(
      `models/${FORMER_PROJECT}/${FORMER_MODEL}/model/latest.json`,
      encode(`${JSON.stringify({ version: 1, manifestSha256: sha256(formerManifestBytes) })}\n`),
    );
    const formerBufKey = await s3.getObject(`${PROJECT_ROOT}/model/buf.yaml`);
    if (formerBufKey !== null) {
      await s3.putObject(`models/${FORMER_PROJECT}/${FORMER_MODEL}/model/1/buf.yaml`, formerBufKey);
    }

    const formerOpened = await run(CLI, ['open', '--project', FORMER_PROJECT, '--model', FORMER_MODEL]);
    if (formerOpened.code !== 0) {
      fail(`открытие модели с Версией прежней раскладки дало код ${formerOpened.code}: ${formerOpened.stderr}`);
    }
    const formerNew = JSON.parse(formerOpened.stdout) as OpenOutput;
    if (formerNew.kind !== 'new') {
      fail(`открытие прочитало Версию модели прежней раскладки: ${formerOpened.stdout}`);
    }
    const formerBytesAfter = await s3.getObject(`models/${FORMER_PROJECT}/${FORMER_MODEL}/model/1/manifest.json`);
    if (formerBytesAfter === null || !Buffer.from(formerBytesAfter).equals(Buffer.from(formerManifestBytes))) {
      fail('открытие тронуло объекты прежней раскладки');
    }
    await versioning(['clean', '--work', formerNew.workDir]);

    // 14. Уборка S3: учебный проект удаляется целиком по известным ключам —
    //     файлы по путям манифестов, включая дерево Liquibase; упаковка
    //     и правило lifecycle остаются — их ставит подготовка.
    createdObjects.push(`${PROJECT_ROOT}/manifest.json`);
    for (const entry of [...manifest.files, ...manifest2.files, ...manifest3.files]) {
      if (entry.path.startsWith('kit/')) continue;
      createdObjects.push(entry.path);
    }
    createdObjects.push(
      `models/${FORMER_PROJECT}/${FORMER_MODEL}/model/1/manifest.json`,
      `models/${FORMER_PROJECT}/${FORMER_MODEL}/model/latest.json`,
      `models/${FORMER_PROJECT}/${FORMER_MODEL}/model/1/buf.yaml`,
    );
    for (const changeId of [openOutput.changeId, reopenOutput.changeId, thirdOutput.changeId, secondOpen.changeId]) {
      createdObjects.push(`${PROJECT_ROOT}/changes/${changeId}/files.json`);
      const draftRecord = await s3.getObject(`${PROJECT_ROOT}/changes/${changeId}/files.json`);
      if (draftRecord !== null) {
        const draft = JSON.parse(new TextDecoder().decode(draftRecord)) as { readonly files: readonly string[] };
        for (const path of draft.files) {
          createdObjects.push(`${PROJECT_ROOT}/changes/${changeId}/${path}`);
        }
      }
    }
    for (const key of createdObjects) {
      await s3.deleteObject(key);
    }
    await rm(join(forgeRoot, '.tmp/model-work'), { recursive: true, force: true });
    await rm(join(forgeRoot, TREE_DIR), { recursive: true, force: true });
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
    'Проверка «рабочая» Версионирования пройдена: подготовка поставила правило lifecycle черновиков и упаковку под суммой описания kit.json; учебная модель сформирована командами — пространство имён из записи рабочего каталога; черновик записан в S3 с тегом forge-kind=draft; Версии модели проекта опубликованы раскладкой 5 — манифест в корне адреса проекта, дерево Liquibase одним деревом и накатывается на пустую базу, индексы в opensearch/v1/, модуль в model/ без папки версии, model/latest.json нет; второе Изменение перезаписало корневой changelog и Index JSON, changeset в одном экземпляре, комплект по манифесту равен экспорту, прежняя ссылка разошлась суммой манифеста; вторая модель проекта открыта видом «изменённое» и опубликована — манифест один, пакеты обеих моделей в model/, changeset обеих моделей в одном дереве, комплект равен экспорту; публикация против устаревшей базовой суммы отказала; Модель проекта загружена по имени проекта — обе модели учебного проекта с их Сущностями и Атрибутами, файлы рабочего каталога байт в байт равны опубликованным, сумма манифеста в S3 прежняя, неопубликованный проект отказан с адресом, рабочий каталог убран; commit Модели проекта с правками — снятый Атрибут, новая Сущность, снятая модель — записан в рабочем каталоге: модуль после commit проходит Сверку 1, «Получить модели» называет изменённый и удалённый файлы, «Получить изменения» — записи действий, сумма манифеста прежняя, рабочий каталог убран; модель прежней раскладки открытием не читается; созданное удалено.',
  );
}

await main();
