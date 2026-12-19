// Задача 1.2 и 2.1: домен операции «Версионирование» — имена проекта и
// модели одним сегментом, адрес модели, идентификатор Изменения модели,
// номер Версии модели по порядку, полнота публикации и ссылка без адреса
// хранилища и ключей доступа.
// Задача 5.1 изменения s3-layout-3: таблица «путь → ключ» раскладки 3 —
// каждая строка таблицы решения 4 design.md; полнота публикации проверяет
// файл модели по адресу пространства имён.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ChangeId,
  ModelAddress,
  ModelName,
  ProjectName,
  VersionNumber,
  entryKeyOf,
  insideForge,
  missingPublishPart,
  packagingKeyOf,
  referenceOf,
  storageKeyOf,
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

test('номер Версии модели — целое с единицы, следующий по порядку', () => {
  assert.equal(VersionNumber.from(1).value, 1);
  assert.throws(() => VersionNumber.from(0), /номер Версии модели/);
  assert.throws(() => VersionNumber.from(1.5), /номер Версии модели/);
  assert.equal(VersionNumber.next(null).value, 1);
  assert.equal(VersionNumber.next(VersionNumber.from(3)).value, 4);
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

test('ссылка называет проект, модель, номер и сумму манифеста — без адреса и ключей', () => {
  const reference = referenceOf({
    manifest: { project: PROJECT, model: 'kwork', version: 2, layout: 3, files: [] },
    manifestSha256: 'a'.repeat(64),
  });
  assert.deepEqual(Object.keys(reference).sort(), ['model', 'project', 'sha256', 'version']);
  assert.equal(reference.project, PROJECT);
  assert.equal(reference.model, 'kwork');
  assert.equal(reference.version, 2);
});

test('ключ хранения — таблица «путь → ключ» раскладки 3, ключ от корня бакета', () => {
  const address = ModelAddress.from(PROJECT, 'achievement-case');
  const root = 'models/experience/achievement-case';
  assert.equal(storageKeyOf(address, 3, 'model/proto/experience/achievement_case/v1/achievement_case.proto'), `${root}/model/3/proto/experience/achievement_case/v1/achievement_case.proto`);
  assert.equal(storageKeyOf(address, 3, 'model/buf.yaml'), `${root}/model/3/buf.yaml`);
  assert.equal(
    storageKeyOf(address, 3, 'kit/changelogs/objects/types/Version20261216000000_create_type_role.sql'),
    `${root}/apply-data/changelogs/objects/types/Version20261216000000_create_type_role.sql`,
  );
  assert.equal(storageKeyOf(address, 3, 'kit/changelogs/root-changelog.xml'), `${root}/apply-data/3/changelogs/root-changelog.xml`);
  assert.equal(storageKeyOf(address, 3, 'kit/opensearch/order.json'), `${root}/apply-data/3/opensearch/order.json`);
  assert.equal(storageKeyOf(address, 3, 'kit/opensearch-mapping/order.json'), `${root}/apply-data/3/opensearch-mapping/order.json`);
  assert.equal(storageKeyOf(address, 3, 'kit/manifest.json'), `${root}/apply-data/3/kit-manifest.json`);
  assert.throws(() => storageKeyOf(address, 3, 'apply-data/opensearch/order.json'), /не входит в раскладку хранения/);
  assert.throws(() => storageKeyOf(address, 3, 'kit/apply.sh'), /не входит в раскладку хранения/);
});

test('ключ упаковки — kit/<сумма описания>/<файл>', () => {
  const packaging = { sha256: 'b'.repeat(64), entries: [] };
  assert.equal(packagingKeyOf(packaging, 'kit/README.md'), `kit/${'b'.repeat(64)}/README.md`);
  assert.equal(packagingKeyOf(packaging, 'kit/liquibase_libs/postgresql-42.7.14.jar'), `kit/${'b'.repeat(64)}/liquibase_libs/postgresql-42.7.14.jar`);
});

test('ключ записи манифеста: раскладки 3 и 2 — по ключу записи, иная — отказ', () => {
  const layout3 = { project: PROJECT, model: 'kwork', version: 2, layout: 3, files: [] };
  assert.equal(
    entryKeyOf(layout3, { path: 'kit/opensearch/order.json', key: 'models/experience/kwork/apply-data/2/opensearch/order.json', sha256: 'a'.repeat(64), size: 1 }),
    'models/experience/kwork/apply-data/2/opensearch/order.json',
  );
  assert.throws(
    () => entryKeyOf(layout3, { path: 'model/buf.yaml', sha256: 'a'.repeat(64), size: 1 }),
    /раскладки 3 без ключа: «model\/buf\.yaml»/,
  );

  const layout2 = { project: PROJECT, model: 'kwork', version: 2, layout: 2, files: [] };
  assert.equal(
    entryKeyOf(layout2, { path: 'kit/changelogs/objects/tables/a.sql', key: 'changelog/objects/tables/a.sql', sha256: 'a'.repeat(64), size: 1 }),
    'changelog/objects/tables/a.sql',
  );

  const former = { project: PROJECT, model: 'kwork', version: 2, files: [] };
  assert.throws(
    () => entryKeyOf(former, { path: 'model/buf.yaml', sha256: 'a'.repeat(64), size: 1 }),
    /называет неподерживаемую раскладку/,
  );
});

test('путь внутри корня forge: без «..», абсолютный — только под корнем', () => {
  assert.equal(insideForge('.tmp/model-work/abc', '/work/forge'), true);
  assert.equal(insideForge('/work/forge/.tmp/a', '/work/forge'), true);
  assert.equal(insideForge('../другой-проект', '/work/forge'), false);
  assert.equal(insideForge('/tmp/kit', '/work/forge'), false);
  assert.equal(insideForge('', '/work/forge'), false);
});
