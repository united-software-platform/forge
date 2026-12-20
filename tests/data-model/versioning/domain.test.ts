// Задача 4.1 изменения s3-layout-4: домен операции «Версионирование» — имена
// проекта и модели одним сегментом, адрес модели, идентификатор Изменения
// модели, полнота публикации и ссылка без адреса хранилища и ключей доступа.
// Правило раскладки 4 — прямое storageKeyOf и обратное kitPathOf по таблице
// решения 6 design.md, ключи кейса models/experience/achievement-case/;
// сегмент v1 одинаков в адресе файла модели и индексов; путь вне правила —
// ошибка. Номера Версий модели нет: версия прото — токен v1.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ChangeId,
  ModelAddress,
  ModelName,
  ProjectName,
  PROTO_VERSION,
  insideForge,
  missingPublishPart,
  packagingKeyOf,
  referenceOf,
  storageKeyOf,
  kitPathOf,
} from '../../../src/data-model/versioning/index.ts';

const PROJECT = 'experience';

test('имя модели — один сегмент строчных букв, цифр и дефисов', () => {
  assert.equal(ModelName.from('kwork').value, 'kwork');
  assert.equal(ModelName.from('shop-orders2').value, 'shop-orders2');
  assert.equal(ModelName.from('a').value, 'a');
});

test('имя модели вне правила отвергается', () => {
  for (const bad of ['shop/orders', 'Kwork', 'kwork-', '-kwork', 'k work', '']) {
    assert.throws(() => ModelName.from(bad), /имя модели/, bad);
  }
});

test('имя проекта — тот же сегмент, что имя модели', () => {
  // Сценарий «Допустимое имя проекта»: experience принят, обращение к S3.
  assert.equal(ProjectName.from('experience').value, 'experience');
  assert.equal(ProjectName.from('my-shop').value, 'my-shop');
});

test('имя проекта вне правила отвергается', () => {
  // Сценарии «Имя проекта с разделителем» и «Проект не задан».
  for (const bad of ['united/experience', 'Experience', 'experience-', '', 'пр']) {
    assert.throws(() => ProjectName.from(bad), /имя проекта/, bad);
  }
});

test('адрес модели — models/<проект>/<модель>, имена проверяются', () => {
  const address = ModelAddress.from(PROJECT, 'achievement-case');
  assert.equal(address.project, PROJECT);
  assert.equal(address.model, 'achievement-case');
  assert.equal(address.root, 'models/experience/achievement-case');
  assert.throws(() => ModelAddress.from('united/experience', 'orders'), /имя проекта/);
  assert.throws(() => ModelAddress.from(PROJECT, 'Shop_Orders'), /имя модели/);
});

test('идентификатор Изменения модели — сегмент до 64 знаков', () => {
  assert.equal(ChangeId.from('d0d4d3ea-1d1c-4a1e-8ef6-3d3d907bc861').value, 'd0d4d3ea-1d1c-4a1e-8ef6-3d3d907bc861');
  for (const bad of ['UPPER', 'a/b', 'a b', `${'a'.repeat(65)}`, '']) {
    assert.throws(() => ChangeId.from(bad), /идентификатор Изменения модели/, bad);
  }
});

test('версия прото — токен v1', () => {
  assert.equal(PROTO_VERSION, 'v1');
});

test('публикация требует buf.yaml и файл модели по адресу пространства имён', () => {
  // Пространство имён записи: experience/achievement-case — experience/achievement_case/v1.
  assert.equal(missingPublishPart(PROJECT, 'achievement-case', ['buf.yaml', 'proto/experience/achievement_case/v1/achievement_case.proto']), undefined);
  assert.equal(missingPublishPart(PROJECT, 'achievement-case', ['proto/experience/achievement_case/v1/achievement_case.proto']), 'модуля модели — buf.yaml');
  assert.equal(missingPublishPart(PROJECT, 'achievement-case', []), 'модуля модели — buf.yaml');
  // Файл модели вне пространства имён записи — имя отсутствующего называет
  // адрес пространства имён.
  assert.equal(
    missingPublishPart(PROJECT, 'achievement-case', ['buf.yaml', 'proto/experience/achievement_case/v1/other.proto']),
    'модуля модели — proto/experience/achievement_case/v1/achievement_case.proto',
  );
  assert.equal(
    missingPublishPart(PROJECT, 'achievement-case', ['buf.yaml', 'proto/experience/achievement_case/v1/model.proto']),
    'модуля модели — proto/experience/achievement_case/v1/achievement_case.proto',
  );
});

test('ссылка называет проект, модель, версию v1 и сумму манифеста — без адреса и ключей', () => {
  const reference = referenceOf({
    manifest: { project: PROJECT, model: 'kwork', version: 'v1', layout: 4, files: [] },
    manifestSha256: 'a'.repeat(64),
  });
  assert.deepEqual(Object.keys(reference).sort(), ['model', 'project', 'sha256', 'version']);
  assert.equal(reference.project, PROJECT);
  assert.equal(reference.model, 'kwork');
  assert.equal(reference.version, 'v1');
});

test('ключ хранения — правило раскладки 4, ключ от корня бакета, без папок версии', () => {
  const address = ModelAddress.from(PROJECT, 'achievement-case');
  const root = 'models/experience/achievement-case';
  // Модуль модели — в model/ без папки версии.
  assert.equal(storageKeyOf(address, 'model/proto/experience/achievement_case/v1/achievement_case.proto'), `${root}/model/proto/experience/achievement_case/v1/achievement_case.proto`);
  assert.equal(storageKeyOf(address, 'model/buf.yaml'), `${root}/model/buf.yaml`);
  // Changeset и корневой changelog — одно дерево Liquibase без версий.
  assert.equal(
    storageKeyOf(address, 'kit/changelogs/objects/types/Version20261216000000_create_type_role.sql'),
    `${root}/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql`,
  );
  assert.equal(storageKeyOf(address, 'kit/changelogs/root-changelog.xml'), `${root}/apply-data/liquibase/changelogs/root-changelog.xml`);
  // Индексы — по версии прото, дополнения mapping — в mapping/.
  assert.equal(storageKeyOf(address, 'kit/opensearch/achievement_case.json'), `${root}/apply-data/opensearch/v1/achievement_case.json`);
  assert.equal(storageKeyOf(address, 'kit/opensearch-mapping/achievement_case.json'), `${root}/apply-data/opensearch/v1/mapping/achievement_case.json`);
  // Путь вне правила — ошибка: манифест комплекта в S3 не хранится,
  // упаковка идёт своим ключом, пути области модели напрямую не задаются.
  assert.throws(() => storageKeyOf(address, 'kit/manifest.json'), /не входит в раскладку хранения/);
  assert.throws(() => storageKeyOf(address, 'apply-data/opensearch/order.json'), /не входит в раскладку хранения/);
  assert.throws(() => storageKeyOf(address, 'kit/apply.sh'), /не входит в раскладку хранения/);
});

test('обратное правило kitPathOf — таблица решения 6 дизайна', () => {
  const address = ModelAddress.from(PROJECT, 'achievement-case');
  const root = 'models/experience/achievement-case';
  assert.equal(kitPathOf(address, `${root}/model/proto/experience/achievement_case/v1/achievement_case.proto`), 'model/proto/experience/achievement_case/v1/achievement_case.proto');
  assert.equal(kitPathOf(address, `${root}/model/buf.yaml`), 'model/buf.yaml');
  assert.equal(
    kitPathOf(address, `${root}/apply-data/liquibase/changelogs/root-changelog.xml`),
    'kit/changelogs/root-changelog.xml',
  );
  assert.equal(
    kitPathOf(address, `${root}/apply-data/liquibase/changelogs/objects/tables/Version20261216000000_create_table_customer.sql`),
    'kit/changelogs/objects/tables/Version20261216000000_create_table_customer.sql',
  );
  assert.equal(kitPathOf(address, `${root}/apply-data/opensearch/v1/achievement_case.json`), 'kit/opensearch/achievement_case.json');
  assert.equal(kitPathOf(address, `${root}/apply-data/opensearch/v1/mapping/achievement_case.json`), 'kit/opensearch-mapping/achievement_case.json');
  assert.equal(kitPathOf(address, `kit/${'b'.repeat(64)}/apply.sh`), 'kit/apply.sh');
  assert.equal(kitPathOf(address, `kit/${'b'.repeat(64)}/liquibase_libs/postgresql-42.7.14.jar`), 'kit/liquibase_libs/postgresql-42.7.14.jar');
  // Путь вне правила — ошибка: манифест в корне адреса, черновики,
  // чужой адрес модели.
  assert.throws(() => kitPathOf(address, `${root}/manifest.json`), /не входит в правило раскладки/);
  assert.throws(() => kitPathOf(address, `${root}/changes/abc/files.json`), /не входит в правило раскладки/);
  assert.throws(() => kitPathOf(address, 'models/experience/orders/model/buf.yaml'), /не входит в правило раскладки/);
});

test('сегмент v1 одинаков в адресе файла модели и индексов', () => {
  const address = ModelAddress.from(PROJECT, 'achievement-case');
  const modelKey = storageKeyOf(address, 'model/proto/experience/achievement_case/v1/achievement_case.proto');
  const indexKey = storageKeyOf(address, 'kit/opensearch/achievement_case.json');
  const segment = (key: string, marker: string) => key.split(`${marker}/`)[1]?.split('/')[0];
  assert.equal(segment(modelKey, 'achievement_case'), PROTO_VERSION);
  assert.equal(segment(indexKey, 'opensearch'), PROTO_VERSION);
});

test('ключ упаковки — kit/<сумма описания>/<файл>', () => {
  const packaging = { sha256: 'b'.repeat(64), entries: [] };
  assert.equal(packagingKeyOf(packaging, 'kit/README.md'), `kit/${'b'.repeat(64)}/README.md`);
  assert.equal(packagingKeyOf(packaging, 'kit/liquibase_libs/postgresql-42.7.14.jar'), `kit/${'b'.repeat(64)}/liquibase_libs/postgresql-42.7.14.jar`);
});

test('путь внутри корня forge: без «..», абсолютный — только под корнем', () => {
  assert.equal(insideForge('.tmp/model-work/abc', '/work/forge'), true);
  assert.equal(insideForge('/work/forge/.tmp/a', '/work/forge'), true);
  assert.equal(insideForge('../другой-проект', '/work/forge'), false);
  assert.equal(insideForge('/tmp/kit', '/work/forge'), false);
  assert.equal(insideForge('', '/work/forge'), false);
});
