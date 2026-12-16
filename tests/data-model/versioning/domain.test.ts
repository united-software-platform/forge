// Задача 1.2: домен операции «Версионирование» — имя модели одним сегментом,
// идентификатор Изменения модели, номер Версии модели по порядку, полнота
// публикации и ссылка без адреса хранилища и ключей доступа.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ChangeId,
  ModelName,
  VersionNumber,
  entryKeyOf,
  insideForge,
  missingPublishPart,
  referenceOf,
  storageKeyOf,
} from '../../../src/data-model/versioning/index.ts';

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

test('публикация требует buf.yaml и proto-файл модели', () => {
  assert.equal(missingPublishPart(['buf.yaml', 'proto/shop/orders/model.proto']), undefined);
  assert.equal(missingPublishPart(['proto/shop/orders/model.proto']), 'модуля модели — buf.yaml');
  assert.equal(missingPublishPart(['buf.yaml', 'proto/shop/orders/other.proto']), 'модуля модели — proto/<пакет>/model.proto');
  assert.equal(missingPublishPart([]), 'модуля модели — buf.yaml');
});

test('ссылка называет модель, номер и сумму манифеста — без адреса и ключей', () => {
  const reference = referenceOf({
    manifest: { model: 'kwork', version: 2, files: [] },
    manifestSha256: 'a'.repeat(64),
  });
  assert.deepEqual(Object.keys(reference).sort(), ['model', 'sha256', 'version']);
  assert.equal(reference.model, 'kwork');
  assert.equal(reference.version, 2);
});

test('ключ хранения — пять ветвей соответствия пути и ключа', () => {
  assert.equal(storageKeyOf(3, 'model/proto/kwork/model.proto'), 'versions/3/model/proto/kwork/model.proto');
  assert.equal(
    storageKeyOf(3, 'kit/changelogs/objects/types/Version20261216000000_create_type_role.sql'),
    'changelog/objects/types/Version20261216000000_create_type_role.sql',
  );
  assert.equal(storageKeyOf(3, 'kit/opensearch/order.json'), 'versions/3/opensearch/order.json');
  assert.equal(storageKeyOf(3, 'kit/opensearch-mapping/order.json'), 'versions/3/opensearch-mapping/order.json');
  assert.equal(storageKeyOf(3, 'kit/changelogs/root-changelog.xml'), 'versions/3/kit/changelogs/root-changelog.xml');
  assert.equal(storageKeyOf(3, 'kit/apply.sh'), 'versions/3/kit/apply.sh');
  assert.throws(() => storageKeyOf(3, 'apply-data/opensearch/order.json'), /не входит в раскладку хранения/);
});

test('ключ записи манифеста: раскладка 2 — по ключу, без поля — номер и путь, иная — отказ', () => {
  const layout2 = { model: 'kwork', version: 2, layout: 2, files: [] };
  assert.equal(
    entryKeyOf(layout2, { path: 'kit/changelogs/objects/tables/a.sql', key: 'changelog/objects/tables/a.sql', sha256: 'a'.repeat(64), size: 1 }),
    'changelog/objects/tables/a.sql',
  );
  assert.throws(
    () => entryKeyOf(layout2, { path: 'model/buf.yaml', sha256: 'a'.repeat(64), size: 1 }),
    /без ключа: «model\/buf\.yaml»/,
  );

  const former = { model: 'kwork', version: 2, files: [] };
  assert.equal(entryKeyOf(former, { path: 'kit/opensearch/order.json', sha256: 'a'.repeat(64), size: 1 }), 'versions/2/kit/opensearch/order.json');

  assert.throws(
    () => entryKeyOf({ model: 'kwork', version: 2, layout: 3, files: [] }, { path: 'model/buf.yaml', sha256: 'a'.repeat(64), size: 1 }),
    /называет неподерживаемую раскладку: 3/,
  );
});

test('путь внутри корня forge: без «..», абсолютный — только под корнем', () => {
  assert.equal(insideForge('.tmp/model-work/abc', '/work/forge'), true);
  assert.equal(insideForge('/work/forge/.tmp/a', '/work/forge'), true);
  assert.equal(insideForge('../другой-проект', '/work/forge'), false);
  assert.equal(insideForge('/tmp/kit', '/work/forge'), false);
  assert.equal(insideForge('', '/work/forge'), false);
});
