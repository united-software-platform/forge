// Доказательство «рабочая» (D12): выведенные данные наката учебного проекта
// применяются к пустым PostgreSQL и OpenSearch — службам окружения; число строк
// databasechangelog равно числу файлов changeset, откат всех changeset удаляет
// созданное и накат повторяется (общий модуль), повторный вывод совпадает
// с первым с точностью до отметки времени. Изменённый черновик: дополнения
// применяются к цели базовой Версии модели и к пустой цели, Сверка Модели
// из базы данных с черновиком даёт код 0 по обеим целям в обоих случаях,
// откат дополнений удаляет созданное ими — кроме значения перечисления, —
// повторный накат после отката значения проходит. Прогон убирает за собой
// созданное. Недоступная служба — ошибка с именем службы, без пропусков.
// Накат, откат и уборка — общий модуль tests/support/apply-training-project.ts.

import pg from 'pg';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  applyTrainingProject,
  changesetFilePaths,
  copyProjectWithoutConfig,
  dropDatabase,
  dropIndices,
  dropIndicesWithPrefix,
  enumValues,
  expectEqualUpToTimestamps,
  putIndices,
  readKitTree,
  recreateDatabase,
  requireSecrets,
  runDbVerifyTool,
  runLiquibaseUpdate,
  runOutputTool,
} from '../../support/apply-training-project.ts';
import { OBJECT_KIND_ORDER, renderRootChangelog } from '../../../src/data-model/apply/infrastructure/liquibase/root-changelog.ts';

const DATABASE_NAME = 'forge_apply_data_check_lb';
const INDEX_PREFIX = 'forge_apply_data_check_';

/** Каталоги рабочей проверки дополнений — внутри git-ignored .tmp. */
const WORK_DIR = '.tmp/apply-data-delta-working';
const BASE_KIT_DIR = join(WORK_DIR, 'base-kit');
const CUMULATIVE_DIR = join(WORK_DIR, 'cumulative');
const DELTA_DATABASE = 'forge_apply_data_check_delta';

/** Учебные модели без forge.yaml — доказательство вывода без файла
 *  конфигурации целей; эталон — ожидаемые данные наката. */
const PREP_DIR = '.tmp/apply-data-working';
const PROJECT_DIR = join(PREP_DIR, 'project');
const CHANGED_DIR = join(PREP_DIR, 'project-changed');
const EXPECTED_DIR = join(import.meta.dirname, '../../support/project/expected');

/** Изменённый учебный проект — фикстура дополнений черновика. */
const changedSourceDir = join(import.meta.dirname, '../../support/project-changed');

/** Эталон учебного проекта: changelogs и Index JSON ожидаемого вывода. */
async function expectedFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      } else {
        files.set(`${prefix}${entry.name}`, await readFile(join(dir, entry.name), 'utf8'));
      }
    }
  };
  await walk(join(EXPECTED_DIR, 'changelogs'), 'changelogs/');
  await walk(join(EXPECTED_DIR, 'opensearch'), 'opensearch/');
  return files;
}

/** Сверка вывода с эталоном: changelogs — с точностью до отметки времени,
 *  Index JSON — байт в байт, имена без префикса. */
async function expectMatchesEtalon(files: ReadonlyMap<string, string>): Promise<void> {
  const expected = await expectedFiles();
  const changelogs = (source: ReadonlyMap<string, string>) =>
    new Map([...source].filter(([path]) => path.startsWith('changelogs/')));
  expectEqualUpToTimestamps(changelogs(files), changelogs(expected), 'вывод без forge.yaml', 'эталон');
  for (const [path, content] of expected) {
    if (!path.startsWith('opensearch/')) continue;
    if (files.get(path) !== content) {
      fail(`Index JSON отличается от эталона: ${path}`);
    }
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Число строк databasechangelog — применённых changeset — в базе проверки. */
async function changelogRowCount(databaseName: string): Promise<number> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5432),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database: databaseName,
  });
  await client.connect();
  try {
    const result = await client.query<{ rows: number }>('SELECT count(*)::int AS rows FROM databasechangelog');
    return result.rows[0].rows;
  } finally {
    await client.end();
  }
}

/** Есть ли объект в базе: таблица или колонка таблицы. */
async function pgHas(databaseName: string, kind: 'table' | 'column', name: string, table?: string): Promise<boolean> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5432),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database: databaseName,
  });
  await client.connect();
  try {
    if (kind === 'table') {
      const result = await client.query(
        'SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2',
        ['public', name],
      );
      return result.rowCount === 1;
    }
    const result = await client.query(
      'SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = $3',
      ['public', table ?? '', name],
    );
    return result.rowCount === 1;
  } finally {
    await client.end();
  }
}

/** Корневой changelog по непустым видам объектов каталога. */
async function writeRootChangelog(kitDir: string): Promise<void> {
  const objectsDir = join(kitDir, 'changelogs', 'objects');
  const kinds: string[] = [];
  for (const entry of await readdir(objectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const files = await readdir(join(objectsDir, entry.name));
    if (files.some((name) => name.endsWith('.sql'))) {
      kinds.push(entry.name);
    }
  }
  const order = new Map(OBJECT_KIND_ORDER.map((kind, index) => [kind as string, index]));
  kinds.sort((a, b) => (order.get(a) ?? order.size) - (order.get(b) ?? order.size));
  const root = renderRootChangelog(kinds);
  await writeFile(join(kitDir, 'changelogs', 'root-changelog.xml'), root.content, 'utf8');
}

async function main(): Promise<void> {
  requireSecrets();
  await dropIndicesWithPrefix(INDEX_PREFIX);

  // 0. Учебные модели без forge.yaml: вывод работает без файла конфигурации.
  await copyProjectWithoutConfig(PROJECT_DIR, join(import.meta.dirname, '../../support/project'));
  await copyProjectWithoutConfig(CHANGED_DIR, changedSourceDir);

  // 1. Первый вывод — сверен с эталоном, повторный — те же файлы
  // с точностью до отметки времени.
  const firstFiles = await runOutputTool(PROJECT_DIR);
  await expectMatchesEtalon(firstFiles);
  const secondFiles = await runOutputTool(PROJECT_DIR);
  expectEqualUpToTimestamps(secondFiles, firstFiles, 'повторный вывод', 'первый вывод');

  // 2. Накат к пустым службам, откат всех changeset и повторный накат.
  const applied = await applyTrainingProject({
    databaseName: DATABASE_NAME,
    indexPrefix: INDEX_PREFIX,
    projectDir: PROJECT_DIR,
  });

  // 3. Полнота подключения: строк databasechangelog столько же, сколько файлов changeset.
  try {
    const rows = await changelogRowCount(DATABASE_NAME);
    const changesets = changesetFilePaths(applied.files).length;
    if (rows !== changesets) {
      fail(`строк databasechangelog ${rows}, а файлов changeset ${changesets} — подключены не все`);
    }
  } finally {
    await applied.cleanup();
  }

  // 4. Изменённый черновик: дополнения к цели базовой Версии модели и к пустой.
  await rm(WORK_DIR, { recursive: true, force: true });
  await mkdir(WORK_DIR, { recursive: true });
  await cp(join(PROJECT_DIR, 'apply-data'), BASE_KIT_DIR, { recursive: true });
  const deltaFiles = await runOutputTool(CHANGED_DIR, ['--base-kit', BASE_KIT_DIR]);

  const deltaChangesets = [...deltaFiles.keys()].filter((path) => path.startsWith('changelogs/objects/') && path.endsWith('.sql'));
  const deltaSqlNames = deltaChangesets.map((path) => path.split('/').pop() ?? '');
  for (const expected of [
    'update_type_order_status_add_value_order_status_cancelled.sql',
    'update_table_customer_add_vip.sql',
    'create_table_shipment.sql',
    'create_primarykey_shipment.sql',
    'create_foreignkey_shipment_order_id.sql',
  ]) {
    if (!deltaSqlNames.some((name) => name.endsWith(expected))) {
      fail(`в дополнениях нет файла ${expected}`);
    }
  }
  if (![...deltaFiles.keys()].some((path) => path === 'opensearch-mapping/customer.json')) {
    fail('в дополнениях нет opensearch-mapping/customer.json');
  }

  // 4а. Цель на базовой Версии модели: база и индексы базового комплекта,
  // затем дополнения — только они и применяются.
  await dropIndicesWithPrefix(INDEX_PREFIX);
  await recreateDatabase(DELTA_DATABASE);
  const createdIndices: string[] = [];
  try {
    const baseUpdate = await runLiquibaseUpdate(join(BASE_KIT_DIR, 'changelogs', 'root-changelog.xml'), DELTA_DATABASE);
    if (baseUpdate !== 0) fail('накат базового комплекта не прошёл');
    const baseFiles = await readKitTree(BASE_KIT_DIR);
    createdIndices.push(...(await putIndices(baseFiles, INDEX_PREFIX)));
    const rowsAfterBase = await changelogRowCount(DELTA_DATABASE);

    const deltaUpdate = await runLiquibaseUpdate(
      join(CHANGED_DIR, 'apply-data', 'changelogs', 'root-changelog.xml'),
      DELTA_DATABASE,
    );
    if (deltaUpdate !== 0) fail('накат дополнений на цель базовой Версии модели не прошёл');
    createdIndices.push(...(await putIndices(deltaFiles, INDEX_PREFIX)));

    if ((await changelogRowCount(DELTA_DATABASE)) !== rowsAfterBase + deltaChangesets.length) {
      fail('на цели базовой Версии модели применены не только дополнения');
    }
    for (const [target, options] of [
      ['postgresql', { database: DELTA_DATABASE }],
      ['opensearch', { indexPrefix: INDEX_PREFIX }],
    ] as const) {
      const code = await runDbVerifyTool(CHANGED_DIR, target, options);
      if (code !== 0) fail(`Сверка 3 (${target}) на цели базовой Версии модели дала код ${code}`);
    }

    // Откат дополнений: созданное ими исчезло, значение перечисления осталось.
    const rollback = await runLiquibaseUpdate(
      join(CHANGED_DIR, 'apply-data', 'changelogs', 'root-changelog.xml'),
      DELTA_DATABASE,
      'rollback-count',
      deltaChangesets.length,
    );
    if (rollback !== 0) fail('откат дополнений не прошёл');
    if (await pgHas(DELTA_DATABASE, 'table', 'shipment')) fail('после отката дополнений таблица shipment осталась');
    if (await pgHas(DELTA_DATABASE, 'column', 'vip', 'customer')) fail('после отката дополнений колонка vip осталась');
    const values = await enumValues(DELTA_DATABASE, 'order_status');
    if (!values.includes('ORDER_STATUS_CANCELLED')) fail('после отката дополнений значение перечисления исчезло — откат не пуст');
    const again = await runLiquibaseUpdate(
      join(CHANGED_DIR, 'apply-data', 'changelogs', 'root-changelog.xml'),
      DELTA_DATABASE,
    );
    if (again !== 0) fail('повторный накат после отката значения не прошёл');
    const valuesAgain = await enumValues(DELTA_DATABASE, 'order_status');
    if (valuesAgain.filter((value) => value === 'ORDER_STATUS_CANCELLED').length !== 1) {
      fail('после повторного наката значение перечисления не одно');
    }
  } finally {
    await dropDatabase(DELTA_DATABASE).catch(() => undefined);
    await dropIndices(createdIndices);
  }

  // 4б. Пустые цели: накопительный changelog — базовый комплект и дополнения
  // рядом — даёт то же состояние, Сверка 3 по обеим целям даёт 0.
  await mkdir(CUMULATIVE_DIR, { recursive: true });
  await cp(BASE_KIT_DIR, CUMULATIVE_DIR, { recursive: true });
  const cumulativeIndices: string[] = [];
  try {
    for (const path of deltaChangesets) {
      const target = join(CUMULATIVE_DIR, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, deltaFiles.get(path) ?? '', 'utf8');
    }
    await cp(join(CHANGED_DIR, 'apply-data', 'opensearch'), join(CUMULATIVE_DIR, 'opensearch'), { recursive: true });
    await cp(join(CHANGED_DIR, 'apply-data', 'opensearch-mapping'), join(CUMULATIVE_DIR, 'opensearch-mapping'), { recursive: true });
    await writeRootChangelog(CUMULATIVE_DIR);

    await dropIndicesWithPrefix(INDEX_PREFIX);
    await recreateDatabase(DELTA_DATABASE);
    const cumulativeUpdate = await runLiquibaseUpdate(join(CUMULATIVE_DIR, 'changelogs', 'root-changelog.xml'), DELTA_DATABASE);
    if (cumulativeUpdate !== 0) fail('накат накопительного комплекта на пустую цель не прошёл');
    const cumulativeFiles = await readKitTree(CUMULATIVE_DIR);
    cumulativeIndices.push(...(await putIndices(cumulativeFiles, INDEX_PREFIX)));
    for (const [target, options] of [
      ['postgresql', { database: DELTA_DATABASE }],
      ['opensearch', { indexPrefix: INDEX_PREFIX }],
    ] as const) {
      const code = await runDbVerifyTool(CHANGED_DIR, target, options);
      if (code !== 0) fail(`Сверка 3 (${target}) на пустой цели дала код ${code}`);
    }
  } finally {
    await dropDatabase(DELTA_DATABASE).catch(() => undefined);
    await dropIndices(cumulativeIndices);
  }

  await rm(PREP_DIR, { recursive: true, force: true });

  console.log(
    'Проверка «рабочая» пройдена: учебная модель без forge.yaml выведена и сверена с эталоном, ' +
      'миграция и схемы применены, откат удалил созданное, ' +
      'накат повторён, повторный вывод совпал с точностью до отметки, созданное удалено. ' +
      'Дополнения: применены к цели базовой Версии модели и к пустой цели, Сверка 3 — код 0 ' +
      'по обеим целям в обоих случаях, откат дополнений оставил значение перечисления, ' +
      'повторный накат после отката значения прошёл.',
  );
}

await main();
