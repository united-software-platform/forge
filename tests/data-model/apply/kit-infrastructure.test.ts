// Задача 2.2: инфраструктура комплекта на временных каталогах — источник
// раскладки читает проект (apply-data/ в каталоге) и снимок (сам каталог),
// пакеты драйвера копируются из liquibase_libs/, писатель собирает манифест
// и шаблоны README.md и apply.sh; в шаблонах нет секретов.
//
// Задача 1.2 изменения model-change-delivery: одна сборка на обе формы —
// писатель в память собирает те же файлы и манифест, что писатель в каталог;
// документ комплекта несёт текст содержимым, двоичное — contentBase64, байты
// восстанавливаются точно.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectoryLayoutSource } from '../../../src/data-model/apply/infrastructure/kit/source.ts';
import { DirectoryKitWriter } from '../../../src/data-model/apply/infrastructure/kit/writer.ts';
import { assembleKit } from '../../../src/data-model/apply/infrastructure/kit/assembly.ts';
import { MemoryKitWriter } from '../../../src/data-model/apply/infrastructure/kit/memory-writer.ts';
import { kitDocument } from '../../../src/data-model/apply/infrastructure/kit/document.ts';
import type { KitContents } from '../../../src/data-model/apply/application/contracts.ts';
import { renderApplyScript, renderKitReadme, KIT_CONSUMER_PARAMETERS } from '../../../src/data-model/apply/infrastructure/kit/templates.ts';

async function makeDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'forge-kit-infra-'));
}

async function writeProject(): Promise<string> {
  const project = await makeDir();
  await mkdir(join(project, 'apply-data/changelogs/objects/types'), { recursive: true });
  await mkdir(join(project, 'apply-data/opensearch'), { recursive: true });
  await writeFile(join(project, 'apply-data/changelogs/root-changelog.xml'), 'root\n');
  await writeFile(join(project, 'apply-data/changelogs/objects/types/Version20261210000000_create_type_status.sql'), 'CREATE TYPE;\n');
  await writeFile(join(project, 'apply-data/opensearch/order.json'), '{}\n');
  return project;
}

async function makeLibs(): Promise<string> {
  const libs = await makeDir();
  await writeFile(join(libs, 'postgresql-42.7.14.jar'), 'fake-jar-bytes');
  return libs;
}

test('источник: моделируемый проект — раскладка в apply-data/ каталога', async () => {
  const project = await writeProject();
  const source = new DirectoryLayoutSource({ resultDir: project, liquibaseLibsDir: await makeLibs() });

  const layout = await source.read();
  assert.deepEqual(
    layout.dataFiles.map((f) => f.path),
    ['changelogs/objects/types/Version20261210000000_create_type_status.sql', 'changelogs/root-changelog.xml', 'opensearch/order.json'],
  );
  assert.deepEqual(new TextDecoder().decode(layout.dataFiles[1].bytes), 'root\n');
});

test('источник: снимок — раскладка в самом каталоге', async () => {
  const project = await writeProject();
  const snapshot = join(project, 'apply-data');
  const source = new DirectoryLayoutSource({ resultDir: snapshot, liquibaseLibsDir: await makeLibs() });

  const layout = await source.read();
  assert.ok(layout.dataFiles.some((f) => f.path === 'changelogs/root-changelog.xml'));
  assert.ok(layout.dataFiles.some((f) => f.path === 'opensearch/order.json'));
});

test('источник: пакеты драйвера идут из liquibase_libs/ с путями комплекта', async () => {
  const project = await writeProject();
  const source = new DirectoryLayoutSource({ resultDir: project, liquibaseLibsDir: await makeLibs() });

  const layout = await source.read();
  assert.deepEqual(layout.driverFiles.map((f) => f.path), ['liquibase_libs/postgresql-42.7.14.jar']);
  assert.deepEqual(new TextDecoder().decode(layout.driverFiles[0].bytes), 'fake-jar-bytes');
});

test('источник: liquibase_libs/ пуст — ошибка окружения с подсказкой', async () => {
  const project = await writeProject();
  const emptyLibs = await makeDir();
  const source = new DirectoryLayoutSource({ resultDir: project, liquibaseLibsDir: emptyLibs });

  await assert.rejects(source.read(), /liquibase_libs.*пуст.*model-apply-data-setup/s);
});

test('источник: liquibase_libs/ нет — ошибка окружения с подсказкой', async () => {
  const project = await writeProject();
  const source = new DirectoryLayoutSource({
    resultDir: project,
    liquibaseLibsDir: join(project, 'no-libs'),
  });

  await assert.rejects(source.read(), /не найден.*model-apply-data-setup/s);
});

test('писатель: apply.sh исполняемый, манифест последний, README на месте', async () => {
  const dest = await makeDir();
  const writer = new DirectoryKitWriter(dest);
  const manifest = await writer.write({
    origin: 'снимок',
    dataFiles: [
      { path: 'changelogs/root-changelog.xml', bytes: new TextEncoder().encode('root\n') },
      { path: 'opensearch/order.json', bytes: new TextEncoder().encode('{}\n') },
    ],
    driverFiles: [{ path: 'liquibase_libs/postgresql-42.7.14.jar', bytes: new TextEncoder().encode('jar') }],
  });

  const scriptStat = await stat(join(dest, 'apply.sh'));
  assert.ok(scriptStat.mode & 0o111, 'apply.sh исполняемый');
  const readme = await readFile(join(dest, 'README.md'), 'utf8');
  assert.match(readme, /Комплект Данных наката/);
  assert.match(readme, /Происхождение: снимок/);
  assert.deepEqual(
    manifest.files.map((f) => f.path).sort(),
    ['README.md', 'apply.sh', 'changelogs/root-changelog.xml', 'liquibase_libs/postgresql-42.7.14.jar', 'opensearch/order.json'],
  );
});

test('шаблоны: секретов нет — только имена переменных окружения', async () => {
  const readme = renderKitReadme('снимок');
  const script = renderApplyScript();
  for (const content of [readme, script]) {
    for (const secretName of ['ZAI_AUTH_TOKEN', 'OPENSEARCH_ADMIN_PASSWORD', 'POSTGRES_PASSWORD']) {
      assert.equal(content.includes(secretName), false, `секрет ${secretName} в шаблоне`);
    }
    // Значений секретов нет: имя переменной встречается только с плейсхолдером.
    for (const match of content.matchAll(/[A-Z_]*PASSWORD="([^"]*)"/g)) {
      assert.notEqual(match[1], '', 'пустой плейсхолдер');
      assert.match(match[1], /^(\$|\{)/, `значение секрета в шаблоне: ${match[0]}`);
    }
  }
  assert.match(script, /LIQUIBASE_COMMAND_PASSWORD/);
  assert.match(script, /KIT_OPENSEARCH_PASSWORD/);
});

test('сценарий наката: аргумент не принимается, пароль — переменной окружения', async () => {
  const script = renderApplyScript();
  assert.match(script, /if \[ "\$\#" -ne 0 \]/);
  assert.match(script, /пароль.*переменной окружения/i);
  assert.match(script, /liquibase update/);
  assert.match(script, /--changelog-file=changelogs\/root-changelog\.xml/);
  assert.match(script, /\$\{KIT_OPENSEARCH_PREFIX:-\}\$index_name/);
});

test('сценарий наката: необязательные параметры читаются с умолчаниями', async () => {
  const script = renderApplyScript();
  for (const parameter of KIT_CONSUMER_PARAMETERS.filter((p) => !p.required)) {
    // Обращение без умолчания — голое $NAME: под set -u оно падает на незаданной переменной.
    assert.equal(
      new RegExp(`\\$${parameter.name}\\b`).test(script),
      false,
      `${parameter.name} читается без умолчания`,
    );
    assert.ok(script.includes(`\${${parameter.name}:-}`), `${parameter.name} читается с умолчанием`);
  }
});

test('сценарий наката: существование индекса проверяется HEAD до PUT', async () => {
  const script = renderApplyScript();
  assert.match(script, /HEAD/);
  const headAt = script.indexOf('--head');
  const putAt = script.indexOf('--request PUT');
  assert.notEqual(headAt, -1, 'HEAD-запрос присутствует');
  assert.notEqual(putAt, -1, 'PUT-запрос присутствует');
  assert.ok(headAt < putAt, 'HEAD встречается раньше --request PUT');
  assert.match(script, /Индекс \$index_name уже существует — пропущен/);
  assert.match(script, /индексов создано — \$created, пропущено — \$skipped/);
});

test('сценарий наката: отказ цели — код 1 с пояснением, код 2 — только до наката', async () => {
  const script = renderApplyScript();
  assert.match(script, /exit 1/);
  assert.match(script, /пустые цели/);
  assert.match(script, /Переход между версиями/);
  // Код 2 остаётся только до наката: аргументы и обязательные параметры.
  const applyAt = script.indexOf('liquibase update');
  let exit2At = script.indexOf('exit 2');
  while (exit2At !== -1) {
    assert.ok(exit2At < applyAt, 'exit 2 встречается после начала наката');
    exit2At = script.indexOf('exit 2', exit2At + 1);
  }
});

test('инструкция комплекта: повторный запуск и переход между версиями', async () => {
  const readme = renderKitReadme('снимок');
  assert.match(readme, /## Переход между версиями/);
  assert.match(readme, /Повторный запуск безопасен/);
  assert.match(readme, /пустые цели и на цели предыдущей Версии модели/);
  assert.match(readme, /существующие индексы не пересоздаются и получают новые/);
  assert.match(readme, /более ранней, чем предыдущая/);
  assert.doesNotMatch(readme, /поверх базы предыдущей не поддерживается/);
  assert.match(readme, /opensearch-mapping\//);
});

test('сценарий наката: дополнения mapping идут после создания индексов', async () => {
  const script = renderApplyScript();
  const putIndexAt = script.indexOf('"$index_url"');
  const mappingAt = script.indexOf('/_mapping');
  assert.notEqual(putIndexAt, -1, 'создание индекса присутствует');
  assert.notEqual(mappingAt, -1, 'дополнение mapping присутствует');
  assert.ok(putIndexAt < mappingAt, 'дополнение mapping идёт после создания индексов');
  assert.match(script, /--data-binary @"\$mapping_json"/);
  assert.match(script, /mapping дополнено — \$mapping_applied/);
});

/** Состав комплекта с двоичным пакетом драйвера — материал тестов писателей и документа. */
const contents: KitContents = {
  origin: 'снимок',
  dataFiles: [
    { path: 'changelogs/root-changelog.xml', bytes: new TextEncoder().encode('root\n') },
    { path: 'opensearch/order.json', bytes: new TextEncoder().encode('{}\n') },
  ],
  driverFiles: [
    { path: 'liquibase_libs/postgresql-42.7.14.jar', bytes: Uint8Array.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x01]) },
  ],
};

test('писатель в память собирает те же файлы и манифест, что писатель в каталог', async () => {
  const dest = await makeDir();
  const directoryManifest = await new DirectoryKitWriter(dest).write(contents);
  const memory = new MemoryKitWriter();
  assert.deepEqual(await memory.write(contents), directoryManifest);
  assert.equal(memory.files.at(-1)?.path, 'manifest.json', 'манифест — последний файл сборки');
  for (const file of memory.files) {
    assert.ok((await readFile(join(dest, file.path))).equals(Buffer.from(file.bytes)), file.path);
  }
});

test('документ комплекта: текст — содержимым, двоичное — contentBase64, байты восстанавливаются точно', () => {
  const assembled = assembleKit(contents);
  const document = kitDocument(assembled.files);
  assert.deepEqual(
    document.files.map((file) => file.path),
    assembled.files.map((file) => file.path),
  );

  // Через JSON туда и обратно — как документ уходит в поток и читается из него.
  const restored = JSON.parse(JSON.stringify(document)) as typeof document;
  for (const [index, entry] of restored.files.entries()) {
    const source = Buffer.from(assembled.files[index].bytes);
    assert.equal(entry.size, source.length, entry.path);
    assert.equal(entry.sha256, createHash('sha256').update(source).digest('hex'), entry.path);
    const bytes = 'content' in entry ? Buffer.from(entry.content, 'utf8') : Buffer.from(entry.contentBase64, 'base64');
    assert.ok(bytes.equals(source), entry.path);
  }

  const jar = restored.files.find((file) => file.path.startsWith('liquibase_libs/'));
  assert.ok(jar !== undefined && 'contentBase64' in jar, 'пакет драйвера идёт двоичным');
  const readme = restored.files.find((file) => file.path === 'README.md');
  assert.ok(readme !== undefined && 'content' in readme && readme.content.includes('Комплект Данных наката'));
});
