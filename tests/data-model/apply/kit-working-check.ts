// Доказательство «рабочая» комплекта Данных наката: учебная модель строится
// без forge.yaml — конфигурация целей упразднена; комплект из учебного
// проекта копируется во временный каталог вне forge, его apply.sh накатывает
// на пустую базу forge_verification_kit и индексы с префиксом
// forge_verification_kit_; один индекс комплекта создаётся заранее — как
// после частичного отказа — и после наката сохраняет свой идентификатор;
// Сверка 3 по обеим целям даёт код 0, строк databasechangelog столько же,
// сколько файлов changeset; повторный запуск — код 0 без новых строк
// databasechangelog, каждый индекс назван пропущенным; копия комплекта
// с переименованными под уникальные имена Index JSON накатывается без
// KIT_OPENSEARCH_PREFIX — созданные индексы без префикса убираются; неверные
// учётные данные PostgreSQL — код 1 с пояснением о пустых целях, в базе ничего
// не применено; пароль аргументом — код 2 и ничего не применено; упаковка
// комплектов двух проектов равна байт-в-байт (задача 7.2 изменения
// apply-data-per-project), происхождение называет манифест, не инструкция.
// Прогон убирает за собой созданное.

import { spawn } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import pg from 'pg';
import { copyProjectWithoutConfig, requireSecrets, runOutputTool } from '../../support/apply-training-project.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const DATABASE_NAME = 'forge_verification_kit';
const INDEX_PREFIX = 'forge_verification_kit_';
/** Маркер имён Index JSON копии без префикса: голые имена учебной модели в общем OpenSearch не создаются. */
const NOPREFIX_MARKER = 'forge_working_check_noprefix_';

/** Учебные модели без forge.yaml — доказательство строит их без файла
 *  конфигурации целей. */
const PREP_DIR = join(forgeRoot, '.tmp/kit-working-check');
const PROJECT_DIR = join(PREP_DIR, 'project');
const CHANGED_DIR = join(PREP_DIR, 'project-changed');
/** Второй проект — учебный с пакетом другого проекта: материал сверки
 *  упаковки комплектов двух проектов. */
const OTHER_DIR = join(PREP_DIR, 'project-other');

/** Учебный проект с пакетом other.example.v1 по адресу пакета — модель example
 *  проекта other: та же модель данных, другой проект-потребитель. */
async function copyProjectAsOther(target: string): Promise<void> {
  await copyProjectWithoutConfig(target, join(forgeRoot, 'tests/support/project'));
  const source = join(target, 'proto/experience/example/v1/example.proto');
  const relocated = join(target, 'proto/other/example/v1/example.proto');
  const proto = await readFile(source, 'utf8');
  await mkdir(dirname(relocated), { recursive: true });
  await writeFile(relocated, proto.replace('package experience.example.v1;', 'package other.example.v1;'));
  await rm(join(target, 'proto/experience'), { recursive: true, force: true });
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function pgPort(): number {
  return Number(process.env.PG_PORT ?? 5432);
}

function osPort(): number {
  return Number(process.env.OPENSEARCH_PORT ?? 9200);
}

function pgConfig(database: string): pg.ClientConfig {
  return {
    host: '127.0.0.1',
    port: pgPort(),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database,
  };
}

async function maintenanceQuery(sql: string): Promise<void> {
  const client = new pg.Client(pgConfig('postgres'));
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

function run(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

/** Окружение потребителя для сценария наката комплекта. */
function consumerEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    KIT_PG_HOST: '127.0.0.1',
    KIT_PG_PORT: String(pgPort()),
    KIT_PG_DATABASE: DATABASE_NAME,
    KIT_PG_USER: 'postgres',
    LIQUIBASE_COMMAND_PASSWORD: process.env.POSTGRES_PASSWORD,
    KIT_OPENSEARCH_URL: `https://127.0.0.1:${osPort()}`,
    KIT_OPENSEARCH_PREFIX: INDEX_PREFIX,
    KIT_OPENSEARCH_USER: 'admin',
    KIT_OPENSEARCH_PASSWORD: process.env.OPENSEARCH_ADMIN_PASSWORD,
    KIT_OPENSEARCH_INSECURE_TLS: 'true',
  };
}

async function countTableRows(database: string, table: string): Promise<number> {
  const client = new pg.Client(pgConfig(database));
  await client.connect();
  try {
    const result = await client.query<{ rows: number }>(`SELECT count(*)::int AS rows FROM ${table}`);
    return result.rows[0].rows;
  } finally {
    await client.end();
  }
}

async function publicTableCount(database: string): Promise<number> {
  const client = new pg.Client(pgConfig(database));
  await client.connect();
  try {
    const result = await client.query<{ rows: number }>(
      "SELECT count(*)::int AS rows FROM information_schema.tables WHERE table_schema = 'public'",
    );
    return result.rows[0].rows;
  } finally {
    await client.end();
  }
}

function osHeaders(): Record<string, string> {
  const authorization =
    'Basic ' + Buffer.from(`admin:${process.env.OPENSEARCH_ADMIN_PASSWORD}`).toString('base64');
  return { 'content-type': 'application/json', authorization };
}

async function indexStatus(indexName: string): Promise<number> {
  const response = await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, { headers: osHeaders() });
  return response.status;
}

async function indexUuid(indexName: string): Promise<string> {
  const response = await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, { headers: osHeaders() });
  if (response.status !== 200) {
    fail(`индекс ${indexName} не читается: HTTP ${response.status}`);
  }
  type IndexBody = Record<string, { settings: { index: { uuid: string } } }>;
  const body = (await response.json()) as IndexBody;
  return body[indexName].settings.index.uuid;
}

/** Имена Index JSON комплекта без .json — префикс потребителя добавляет сценарий наката. */
async function kitIndexBases(kitDir: string): Promise<string[]> {
  const names = await readdir(join(kitDir, 'opensearch'));
  return names.filter((name) => name.endsWith('.json')).map((name) => name.replace(/\.json$/, '')).sort();
}

/** Файлы changeset комплекта — SQL в каталогах видов объектов. */
async function kitChangesetCount(kitDir: string): Promise<number> {
  let count = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name));
      } else if (dir.includes('objects') && entry.name.endsWith('.sql')) {
        count += 1;
      }
    }
  };
  await walk(join(kitDir, 'changelogs', 'objects'));
  return count;
}

async function main(): Promise<void> {
  requireSecrets();
  await copyProjectWithoutConfig(PROJECT_DIR, join(forgeRoot, 'tests/support/project'));
  await copyProjectWithoutConfig(CHANGED_DIR, join(forgeRoot, 'tests/support/project-changed'));
  await copyProjectAsOther(OTHER_DIR);

  // 1. Свежие Данные наката учебного проекта и комплект из них.
  await runOutputTool(PROJECT_DIR);
  const exported = await mkdtemp(join(tmpdir(), 'forge-kit-export-'));
  const exportRun = await run(
    process.execPath,
    ['src/data-model/apply/cli.ts', PROJECT_DIR, 'export', '--dest', exported],
    forgeRoot,
    process.env,
  );
  if (exportRun.code !== 0) {
    fail(`экспорт комплекта завершился кодом ${exportRun.code}: ${exportRun.stderr}`);
  }

  // 2. Копия комплекта вне forge — как её получает потребитель.
  const consumerDir = await mkdtemp(join(tmpdir(), 'forge-kit-consumer-'));
  await cp(exported, join(consumerDir, 'kit'), { recursive: true });
  const kitDir = join(consumerDir, 'kit');
  await chmod(join(kitDir, 'apply.sh'), 0o755);

  const indexBases = await kitIndexBases(kitDir);
  const indexNames = indexBases.map((base) => `${INDEX_PREFIX}${base}`);
  const changesetCount = await kitChangesetCount(kitDir);
  if (indexNames.length === 0 || changesetCount === 0) {
    fail('комплект без Index JSON или без файлов changeset — проверка пройдена зря');
  }

  // 2б. Упаковка комплекта не зависит от проекта (сценарий «Два комплекта»):
  //     комплект второго проекта — other — собран тем же путём; README.md,
  //     apply.sh и liquibase_libs/ комплектов двух проектов равны
  //     байт-в-байт, происхождение называет манифест комплекта, не инструкция.
  await runOutputTool(OTHER_DIR);
  const otherExported = await mkdtemp(join(tmpdir(), 'forge-kit-other-export-'));
  const otherExportRun = await run(
    process.execPath,
    ['src/data-model/apply/cli.ts', OTHER_DIR, 'export', '--dest', otherExported],
    forgeRoot,
    process.env,
  );
  if (otherExportRun.code !== 0) {
    fail(`экспорт комплекта второго проекта завершился кодом ${otherExportRun.code}: ${otherExportRun.stderr}`);
  }
  const otherKitDir = otherExported;
  const kitDrivers = (await readdir(join(kitDir, 'liquibase_libs'))).sort();
  const otherDrivers = (await readdir(join(otherKitDir, 'liquibase_libs'))).sort();
  if (kitDrivers.join('\n') !== otherDrivers.join('\n') || kitDrivers.length === 0) {
    fail(`набор пакетов драйвера различается между проектами: ${kitDrivers.join(', ')} / ${otherDrivers.join(', ')}`);
  }
  const packagingPaths = ['README.md', 'apply.sh', ...kitDrivers.map((name) => `liquibase_libs/${name}`)];
  for (const packagingPath of packagingPaths) {
    const firstKitFile = await readFile(join(kitDir, packagingPath));
    const otherKitFile = await readFile(join(otherKitDir, packagingPath));
    if (!firstKitFile.equals(otherKitFile)) {
      fail(`упаковка различается между проектами: ${packagingPath}`);
    }
  }
  const kitReadme = await readFile(join(kitDir, 'README.md'), 'utf8');
  if (/Происхождение/.test(kitReadme)) {
    fail('инструкция комплекта называет происхождение — упаковка зависит от проекта');
  }
  for (const dir of [kitDir, otherKitDir]) {
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as { origin?: string };
    if (typeof manifest.origin !== 'string' || manifest.origin === '') {
      fail('манифест комплекта не называет происхождение');
    }
  }

  // 3. Пустая база; пароль аргументом — код 2 и ничего не применено.
  await maintenanceQuery(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  await maintenanceQuery(`CREATE DATABASE ${DATABASE_NAME}`);
  // Остатки прерванного прогона убираются: индексы проверки — с префиксом
  // комплекта и с маркером копии без префикса.
  for (const indexName of [...indexNames, `${NOPREFIX_MARKER}*`]) {
    await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
      method: 'DELETE',
      headers: osHeaders(),
    }).catch(() => undefined);
  }

  const withPasswordArg = await run('./apply.sh', ['--password=secret'], kitDir, consumerEnv());
  if (withPasswordArg.code !== 2) {
    fail(`пароль аргументом: ожидался код 2, получен ${withPasswordArg.code}\nstderr: ${withPasswordArg.stderr}`);
  }
  if (!withPasswordArg.stderr.includes('переменной окружения')) {
    fail(`пароль аргументом: сообщение не называет переменную окружения: ${withPasswordArg.stderr}`);
  }
  if ((await publicTableCount(DATABASE_NAME)) !== 0) {
    fail('пароль аргументом: в базе что-то применено');
  }

  // 4. Один индекс комплекта существует заранее — как после частичного отказа.
  const precreatedBase = indexBases[0];
  const precreatedName = `${INDEX_PREFIX}${precreatedBase}`;
  const precreatedJson = await readFile(join(kitDir, 'opensearch', `${precreatedBase}.json`), 'utf8');
  const precreated = await fetch(`https://127.0.0.1:${osPort()}/${precreatedName}`, {
    method: 'PUT',
    headers: osHeaders(),
    body: precreatedJson,
  });
  if (precreated.status !== 200) {
    fail(`индекс ${precreatedName} не создался заранее: HTTP ${precreated.status}`);
  }
  const precreatedUuid = await indexUuid(precreatedName);

  // 5. Накат на частично занятую цель: существующий индекс пропущен с прежним
  // идентификатором, прочие созданы.
  const applyRun = await run('./apply.sh', [], kitDir, consumerEnv());
  if (applyRun.code !== 0) {
    fail(`apply.sh завершился кодом ${applyRun.code}\nstdout: ${applyRun.stdout}\nstderr: ${applyRun.stderr}`);
  }
  if (!applyRun.stdout.includes(`Индекс ${precreatedBase} уже существует — пропущен`)) {
    fail(`apply.sh не назвал заранее существовавший индекс ${precreatedBase} пропущенным:\n${applyRun.stdout}`);
  }
  if ((await indexUuid(precreatedName)) !== precreatedUuid) {
    fail(`индекс ${precreatedName} пересоздан: идентификатор изменился`);
  }
  for (const indexName of indexNames) {
    if ((await indexStatus(indexName)) !== 200) {
      fail(`индекс ${indexName} не создан`);
    }
  }

  // 6. Строк databasechangelog столько же, сколько файлов changeset.
  const changelogRows = await countTableRows(DATABASE_NAME, 'databasechangelog');
  if (changelogRows !== changesetCount) {
    fail(`строк databasechangelog ${changelogRows}, а файлов changeset ${changesetCount}`);
  }

  // 7. Сверка 3 по обеим целям — код 0.
  const verify = async (targetArgs: readonly string[], title: string): Promise<void> => {
    const result = await run(
      process.execPath,
      ['src/data-model/verification/cli.ts', PROJECT_DIR, ...targetArgs],
      forgeRoot,
      { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    );
    if (result.code !== 0) {
      fail(`Сверка 3 (${title}) дала код ${result.code}: ${result.stdout}${result.stderr}`);
    }
  };
  try {
    await verify(['--target', 'postgresql', '--database', DATABASE_NAME], 'реляционная цель');
    await verify(['--target', 'opensearch', '--index-prefix', INDEX_PREFIX], 'поисковая цель');
  } catch (error) {
    if (error instanceof TypeError) {
      fail(`Служба OpenSearch (порт ${osPort()}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${error.message}`);
    }
    throw error;
  }

  // 8. Повторный запуск — код 0, новых строк databasechangelog нет, каждый
  // индекс назван пропущенным.
  const rerun = await run('./apply.sh', [], kitDir, consumerEnv());
  if (rerun.code !== 0) {
    fail(`повторный запуск завершился кодом ${rerun.code}\nstdout: ${rerun.stdout}\nstderr: ${rerun.stderr}`);
  }
  const rowsAfterRerun = await countTableRows(DATABASE_NAME, 'databasechangelog');
  if (rowsAfterRerun !== changelogRows) {
    fail(`повторный запуск изменил databasechangelog: было ${changelogRows}, стало ${rowsAfterRerun}`);
  }
  for (const base of indexBases) {
    if (!rerun.stdout.includes(`Индекс ${base} уже существует — пропущен`)) {
      fail(`повторный запуск не назвал индекс ${base} пропущенным:\n${rerun.stdout}`);
    }
  }

  // 9. Копия комплекта с переименованными под уникальные имена Index JSON
  // накатывается без KIT_OPENSEARCH_PREFIX: индексы без префикса созданы и убраны.
  const noprefixDir = join(consumerDir, 'kit-noprefix');
  await cp(exported, noprefixDir, { recursive: true });
  await chmod(join(noprefixDir, 'apply.sh'), 0o755);
  const noprefixBases: string[] = [];
  for (const base of indexBases) {
    const renamedBase = `${NOPREFIX_MARKER}${base}`;
    await rename(join(noprefixDir, 'opensearch', `${base}.json`), join(noprefixDir, 'opensearch', `${renamedBase}.json`));
    noprefixBases.push(renamedBase);
  }
  const noprefixEnv = consumerEnv();
  delete noprefixEnv.KIT_OPENSEARCH_PREFIX;
  const noprefixRun = await run('./apply.sh', [], noprefixDir, noprefixEnv);
  if (noprefixRun.code !== 0) {
    fail(`накат без префикса завершился кодом ${noprefixRun.code}\nstdout: ${noprefixRun.stdout}\nstderr: ${noprefixRun.stderr}`);
  }
  for (const base of noprefixBases) {
    if ((await indexStatus(base)) !== 200) {
      fail(`индекс без префикса ${base} не создан`);
    }
  }
  for (const base of noprefixBases) {
    await fetch(`https://127.0.0.1:${osPort()}/${base}`, {
      method: 'DELETE',
      headers: osHeaders(),
    }).catch(() => undefined);
  }
  for (const base of noprefixBases) {
    if ((await indexStatus(base)) !== 404) {
      fail(`индекс без префикса ${base} не убран после проверки`);
    }
  }

  // 10. Неверные учётные данные PostgreSQL: пользователь не существует, пароль
  // неверен (стенд в trust — пароль не сверяет, поэтому пользователь несуществующий;
  // на стенде со сверкой пароля отказ даёт пароль). Код 1 и пояснение о пустых
  // целях, в свежей базе ничего не применено.
  await maintenanceQuery(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  await maintenanceQuery(`CREATE DATABASE ${DATABASE_NAME}`);
  const wrongPasswordEnv = consumerEnv();
  wrongPasswordEnv.KIT_PG_USER = 'forge_kit_absent_user';
  wrongPasswordEnv.LIQUIBASE_COMMAND_PASSWORD = 'неверный-пароль-проверки-комплекта';
  const wrongPassword = await run('./apply.sh', [], kitDir, wrongPasswordEnv);
  if (wrongPassword.code !== 1) {
    fail(`неверные учётные данные: ожидался код 1, получен ${wrongPassword.code}\nstdout: ${wrongPassword.stdout}\nstderr: ${wrongPassword.stderr}`);
  }
  if (!wrongPassword.stderr.includes('пустые цели')) {
    fail(`неверные учётные данные: пояснение не называет пустые цели:\n${wrongPassword.stderr}`);
  }
  if ((await publicTableCount(DATABASE_NAME)) !== 0) {
    fail('неверные учётные данные: в базе что-то применено');
  }

  // 11. Уборка: база и индексы удалены.
  await maintenanceQuery(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  for (const indexName of indexNames) {
    await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
      method: 'DELETE',
      headers: osHeaders(),
    }).catch(() => undefined);
  }
  for (const indexName of indexNames) {
    if ((await indexStatus(indexName)) !== 404) {
      fail(`индекс ${indexName} не удалён после проверки`);
    }
  }

  // 12. Комплект с дополнениями: вывод изменённого черновика с базовым
  // комплектом (копия комплекта Версии 1), накопительный комплект — на цели
  // предыдущей Версии модели и на чистые цели.
  await run(process.execPath, ['src/data-model/apply/cli.ts', CHANGED_DIR, '--base-kit', exported], forgeRoot, {
    ...process.env,
  }).then((result) => {
    if (result.code !== 0) {
      fail(`вывод дополнений с базовым комплектом завершился кодом ${result.code}: ${result.stderr}`);
    }
  });
  const deltaExported = await mkdtemp(join(tmpdir(), 'forge-kit-delta-'));
  const deltaExportRun = await run(
    process.execPath,
    ['src/data-model/apply/cli.ts', CHANGED_DIR, 'export', '--dest', deltaExported, '--base-kit', exported],
    forgeRoot,
    process.env,
  );
  if (deltaExportRun.code !== 0) {
    fail(`экспорт накопительного комплекта завершился кодом ${deltaExportRun.code}: ${deltaExportRun.stderr}`);
  }
  const deltaConsumerDir = await mkdtemp(join(tmpdir(), 'forge-kit-delta-consumer-'));
  await cp(deltaExported, join(deltaConsumerDir, 'kit'), { recursive: true });
  const deltaKitDir = join(deltaConsumerDir, 'kit');
  await chmod(join(deltaKitDir, 'apply.sh'), 0o755);
  const deltaChangesetCount = await kitChangesetCount(deltaKitDir);
  const deltaIndexBases = await kitIndexBases(deltaKitDir);

  // 12в. Упаковка не зависит и от Версии модели: комплект с дополнениями —
  //      той же упаковкой, что базовый комплект и комплект второго проекта.
  for (const packagingPath of packagingPaths) {
    const baseKitFile = await readFile(join(kitDir, packagingPath));
    const deltaKitFile = await readFile(join(deltaKitDir, packagingPath));
    if (!baseKitFile.equals(deltaKitFile)) {
      fail(`упаковка различается между Версиями модели: ${packagingPath}`);
    }
  }

  // 12а. Цели предыдущей Версии модели: накат комплекта Версии 1, строка
  // данных, затем комплект с дополнениями — только дополнения и применяются.
  await maintenanceQuery(`CREATE DATABASE ${DATABASE_NAME}`);
  await run('./apply.sh', [], kitDir, consumerEnv()).then((result) => {
    if (result.code !== 0) {
      fail(`накат базового комплекта на цели предыдущей Версии завершился кодом ${result.code}: ${result.stderr}`);
    }
  });
  const rowsAfterBase = await countTableRows(DATABASE_NAME, 'databasechangelog');
  const dataClient = new pg.Client(pgConfig(DATABASE_NAME));
  await dataClient.connect();
  try {
    await dataClient.query(
      "INSERT INTO customer (id, name, birth_date) VALUES ('11111111-1111-1111-1111-111111111111', 'Иван', '1990-01-01')",
    );
  } finally {
    await dataClient.end();
  }
  const baseUuids = new Map<string, string>();
  for (const indexName of indexNames) {
    baseUuids.set(indexName, await indexUuid(indexName));
  }

  const deltaApply = await run('./apply.sh', [], deltaKitDir, consumerEnv());
  if (deltaApply.code !== 0) {
    fail(`накат комплекта с дополнениями на цели предыдущей Версии завершился кодом ${deltaApply.code}\nstdout: ${deltaApply.stdout}\nstderr: ${deltaApply.stderr}`);
  }
  const rowsAfterDelta = await countTableRows(DATABASE_NAME, 'databasechangelog');
  const deltaFileCount = deltaChangesetCount - changesetCount;
  if (rowsAfterDelta !== rowsAfterBase + deltaFileCount) {
    fail(`строк databasechangelog выросло на ${rowsAfterDelta - rowsAfterBase}, а файлов дополнений ${deltaFileCount}`);
  }
  const dataCheck = new pg.Client(pgConfig(DATABASE_NAME));
  await dataCheck.connect();
  try {
    const row = await dataCheck.query<{ rows: number }>(
      "SELECT count(*)::int AS rows FROM customer WHERE name = 'Иван'",
    );
    if (row.rows[0].rows !== 1) {
      fail('строка данных не пережила накат дополнений');
    }
  } finally {
    await dataCheck.end();
  }
  for (const indexName of indexNames) {
    if ((await indexUuid(indexName)) !== baseUuids.get(indexName)) {
      fail(`прежний индекс ${indexName} пересоздан при накате дополнений`);
    }
  }
  const customerMapping = await (await fetch(`https://127.0.0.1:${osPort()}/${INDEX_PREFIX}customer/_mapping`, { headers: osHeaders() })).json() as Record<string, { mappings?: { properties?: Record<string, unknown> } }>;
  const customerProperties = customerMapping[`${INDEX_PREFIX}customer`]?.mappings?.properties;
  if (customerProperties === undefined || !('vip' in customerProperties)) {
    fail('mapping прежнего индекса не получил новое поле vip');
  }
  if ((await indexStatus(`${INDEX_PREFIX}shipment`)) !== 200) {
    fail('новый индекс shipment не создан комплектом с дополнениями');
  }
  for (const [targetArgs, title] of [
    [['--target', 'postgresql', '--database', DATABASE_NAME], 'реляционная цель'],
    [['--target', 'opensearch', '--index-prefix', INDEX_PREFIX], 'поисковая цель'],
  ] as const) {
    const result = await run(
      process.execPath,
      ['src/data-model/verification/cli.ts', CHANGED_DIR, ...targetArgs],
      forgeRoot,
      { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    );
    if (result.code !== 0) {
      fail(`Сверка 3 (${title}) на цели базовой Версии дала код ${result.code}: ${result.stdout}${result.stderr}`);
    }
  }

  // 12б. Чистые цели: тот же комплект — то же состояние, повторный запуск —
  // код 0 без изменений.
  await maintenanceQuery(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  await maintenanceQuery(`CREATE DATABASE ${DATABASE_NAME}`);
  for (const indexName of deltaIndexBases.map((base) => `${INDEX_PREFIX}${base}`)) {
    await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
      method: 'DELETE',
      headers: osHeaders(),
    }).catch(() => undefined);
  }
  const cleanApply = await run('./apply.sh', [], deltaKitDir, consumerEnv());
  if (cleanApply.code !== 0) {
    fail(`накат комплекта с дополнениями на чистые цели завершился кодом ${cleanApply.code}\nstdout: ${cleanApply.stdout}\nstderr: ${cleanApply.stderr}`);
  }
  if ((await countTableRows(DATABASE_NAME, 'databasechangelog')) !== deltaChangesetCount) {
    fail('на чистых целях применены не все changeset накопительного комплекта');
  }
  for (const [targetArgs, title] of [
    [['--target', 'postgresql', '--database', DATABASE_NAME], 'реляционная цель'],
    [['--target', 'opensearch', '--index-prefix', INDEX_PREFIX], 'поисковая цель'],
  ] as const) {
    const result = await run(
      process.execPath,
      ['src/data-model/verification/cli.ts', CHANGED_DIR, ...targetArgs],
      forgeRoot,
      { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    );
    if (result.code !== 0) {
      fail(`Сверка 3 (${title}) на чистых целях дала код ${result.code}: ${result.stdout}${result.stderr}`);
    }
  }
  const deltaRerun = await run('./apply.sh', [], deltaKitDir, consumerEnv());
  if (deltaRerun.code !== 0) {
    fail(`повторный запуск комплекта с дополнениями завершился кодом ${deltaRerun.code}\nstdout: ${deltaRerun.stdout}\nstderr: ${deltaRerun.stderr}`);
  }
  if ((await countTableRows(DATABASE_NAME, 'databasechangelog')) !== deltaChangesetCount) {
    fail('повторный запуск изменил databasechangelog');
  }

  // 13. Уборка второй серии: база и индексы удалены.
  await maintenanceQuery(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  for (const indexName of deltaIndexBases.map((base) => `${INDEX_PREFIX}${base}`)) {
    await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
      method: 'DELETE',
      headers: osHeaders(),
    }).catch(() => undefined);
  }

  await rm(consumerDir, { recursive: true, force: true });
  await rm(exported, { recursive: true, force: true });
  await rm(otherExported, { recursive: true, force: true });
  await rm(deltaConsumerDir, { recursive: true, force: true });
  await rm(deltaExported, { recursive: true, force: true });
  await rm(PREP_DIR, { recursive: true, force: true });

  console.log(
    `Проверка «рабочая» комплекта пройдена: apply.sh накатил ${changesetCount} changeset и ${indexNames.length} индексов из копии вне forge, заранее существовавший индекс пропущен с прежним идентификатором, повторный запуск — код 0 без новых строк databasechangelog, накат без префикса создал и убрал индексы, неверные учётные данные — код 1 с пояснением о пустых целях, Сверка 3 по обеим целям — код 0, пароль аргументом отклонён, созданное удалено. Упаковка комплектов двух проектов (experience и other) и двух Версий модели равна байт-в-байт (${packagingPaths.join(', ')}), происхождение называет манифест, не инструкция. Комплект с дополнениями (${deltaFileCount} файлов) накатился на цели предыдущей Версии модели — строка данных на месте, прежние индексы не пересозданы, mapping получил новое поле — и на чистые цели, повторный запуск — код 0.`,
  );
}

await main();
