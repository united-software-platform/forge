// Задача 2.2 изменения apply-data-per-project: рабочие каталоги запуска —
// создание с записью .forge-work.json (проект, модель записи, идентификатор,
// суммы манифеста; у каталога импорта модели нет), скачивание файлов
// базовой версии проекта в корень, отметка публикации, удаление; каталог
// игнорируется git; модуль модели — без forge.yaml.

const PROJECT = 'experience';

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DirectoryWorkingCopies,
  DirectoryWorkingFilesSource,
} from '../../../src/data-model/versioning/infrastructure/working-copies.ts';

async function makeRoot(): Promise<{ readonly forgeRoot: string; readonly cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'forge-work-'));
  return { forgeRoot: dir, cleanup: () => import('node:fs/promises').then((fs) => fs.rm(dir, { recursive: true, force: true })) };
}

test('создание: запись рабочего каталога называет суммы манифеста', async () => {
  const { forgeRoot, cleanup } = await makeRoot();
  try {
    const copies = new DirectoryWorkingCopies({ forgeRoot });
    const { workDir } = await copies.create({ project: PROJECT, model: 'kwork', changeId: 'c-1', baseManifestSha256: 'b'.repeat(64) });

    assert.equal(workDir, '.tmp/model-work/c-1');
    const record = await copies.record(workDir);
    assert.deepEqual(record, { project: PROJECT, model: 'kwork', changeId: 'c-1', baseManifestSha256: 'b'.repeat(64) });

    await copies.markPublished(workDir, 'a'.repeat(64));
    assert.deepEqual(await copies.record(workDir), {
      project: PROJECT,
      model: 'kwork',
      changeId: 'c-1',
      baseManifestSha256: 'b'.repeat(64),
      publishedManifestSha256: 'a'.repeat(64),
    });
  } finally {
    await cleanup();
  }
});

test('создание без модели — каталог импорта: записи модель не называет', async () => {
  const { forgeRoot, cleanup } = await makeRoot();
  try {
    const copies = new DirectoryWorkingCopies({ forgeRoot });
    const { workDir } = await copies.create({ project: PROJECT, changeId: 'import-c-9' });
    assert.deepEqual(await copies.record(workDir), { project: PROJECT, changeId: 'import-c-9' });
  } finally {
    await cleanup();
  }
});

test('запись файлов базовой версии — в корень рабочего каталога', async () => {
  const { forgeRoot, cleanup } = await makeRoot();
  try {
    const copies = new DirectoryWorkingCopies({ forgeRoot });
    const { workDir } = await copies.create({ project: PROJECT, model: 'kwork', changeId: 'c-2' });

    await copies.writeFiles(workDir, [
      { path: 'buf.yaml', bytes: new TextEncoder().encode('modules:') },
      { path: 'proto/shop/model.proto', bytes: new TextEncoder().encode('syntax') },
    ]);

    assert.equal(await readFile(join(forgeRoot, workDir, 'buf.yaml'), 'utf8'), 'modules:');
    assert.equal(await readFile(join(forgeRoot, workDir, 'proto/shop/model.proto'), 'utf8'), 'syntax');
  } finally {
    await cleanup();
  }
});

test('путь файла с выходом за рабочий каталог — ошибка', async () => {
  const { forgeRoot, cleanup } = await makeRoot();
  try {
    const copies = new DirectoryWorkingCopies({ forgeRoot });
    const { workDir } = await copies.create({ project: PROJECT, model: 'kwork', changeId: 'c-3' });
    await assert.rejects(
      () => copies.writeFiles(workDir, [{ path: '../побег', bytes: new Uint8Array(0) }]),
      /выходит за рабочий каталог/,
    );
  } finally {
    await cleanup();
  }
});

test('удаление убирает рабочий каталог; записи больше нет', async () => {
  const { forgeRoot, cleanup } = await makeRoot();
  try {
    const copies = new DirectoryWorkingCopies({ forgeRoot });
    const { workDir } = await copies.create({ project: PROJECT, model: 'kwork', changeId: 'c-4' });
    await copies.remove(workDir);
    assert.equal(await copies.record(workDir), null);
  } finally {
    await cleanup();
  }
});

test('источник файлов: модуль модели и apply-data с путями относительно каталога', async () => {
  const { forgeRoot, cleanup } = await makeRoot();
  try {
    const copies = new DirectoryWorkingCopies({ forgeRoot });
    const source = new DirectoryWorkingFilesSource({ forgeRoot });
    const { workDir } = await copies.create({ project: PROJECT, model: 'kwork', changeId: 'c-5' });
    await copies.writeFiles(workDir, [
      { path: 'buf.yaml', bytes: new Uint8Array(1) },
      { path: 'forge.yaml', bytes: new Uint8Array(1) },
      { path: '.forge-work.json', bytes: new Uint8Array(1) },
      { path: 'proto/kwork/model.proto', bytes: new Uint8Array(1) },
      { path: 'vendor/google/type/date.proto', bytes: new Uint8Array(1) },
      { path: 'apply-data/changelogs/root-changelog.xml', bytes: new Uint8Array(1) },
      { path: 'apply-data/opensearch/customer.json', bytes: new Uint8Array(1) },
    ]);

    const moduleFiles = await source.moduleModelFiles(workDir);
    // Модуль модели без forge.yaml: файл не входит в модуль, лежит ли он
    // в каталоге.
    assert.deepEqual(
      moduleFiles.map((file) => file.path),
      ['buf.yaml', 'proto/kwork/model.proto', 'vendor/google/type/date.proto'],
    );

    const applyData = await source.applyDataFiles(workDir);
    assert.deepEqual(
      applyData.map((file) => file.path),
      ['apply-data/changelogs/root-changelog.xml', 'apply-data/opensearch/customer.json'],
    );
  } finally {
    await cleanup();
  }
});

test('рабочий каталог в корне forge игнорируется git', () => {
  // .tmp/ уже в .gitignore корня forge — проверка на месте: путь рабочего
  // каталога внутри .tmp/ называется игнорируемым.
  const forgeRoot = resolve(import.meta.dirname, '../../../..');
  const workDir = join(forgeRoot, '.tmp/model-work/probe-git');
  const check = (path: string): boolean => {
    try {
      execFileSync('git', ['-C', forgeRoot, 'check-ignore', '--quiet', path]);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(check(workDir), true, `${workDir} должен быть в .gitignore через .tmp/`);
});
