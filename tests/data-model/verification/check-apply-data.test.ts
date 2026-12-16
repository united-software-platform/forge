// Задача 5.2: Сверка 2 на подставном порте — применимость к обеим целям,
// неприменимость по каждой причине (отказ пробы Liquibase, Index JSON
// не разбирается, нет mappings.properties, индекс уже есть), ошибка среды —
// ошибка окружения. Применимость не вызывает изменяющих методов порта:
// у порта их и нет — сверяются только чтения.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { CheckApplyDataUseCase } from '../../../src/data-model/verification/application/check-apply-data.ts';
import type {
  ApplyDataProbe,
  ApplyIndexFile,
  CheckApplyDataOutput,
  CheckApplyDataReporter,
  MigrationPreview,
} from '../../../src/data-model/verification/application/contracts.ts';

class MemoryReporter implements CheckApplyDataReporter {
  readonly outText: string[] = [];
  readonly errText: string[] = [];

  out(text: string): void {
    this.outText.push(text);
  }

  err(text: string): void {
    this.errText.push(text);
  }
}

type ProbeCall = 'requireDatabase' | 'previewMigrations' | 'listIndices' | 'readIndexFiles' | 'readMappingFiles';

class FakeProbe implements ApplyDataProbe {
  readonly calls: ProbeCall[] = [];
  failRequireWith: Error | undefined;
  failReadWith: Error | undefined;
  preview: MigrationPreview = { code: 0, output: '-- SQL' };
  indices: readonly string[] = [];
  files: readonly ApplyIndexFile[] = [];
  mappings: readonly ApplyIndexFile[] = [];

  async requireDatabase(): Promise<void> {
    this.calls.push('requireDatabase');
    if (this.failRequireWith !== undefined) {
      throw this.failRequireWith;
    }
  }

  async previewMigrations(): Promise<MigrationPreview> {
    this.calls.push('previewMigrations');
    return this.preview;
  }

  async listIndices(): Promise<readonly string[]> {
    this.calls.push('listIndices');
    return this.indices;
  }

  async readIndexFiles(): Promise<readonly ApplyIndexFile[]> {
    this.calls.push('readIndexFiles');
    if (this.failReadWith !== undefined) {
      throw this.failReadWith;
    }
    return this.files;
  }

  async readMappingFiles(): Promise<readonly ApplyIndexFile[]> {
    this.calls.push('readMappingFiles');
    return this.mappings;
  }
}

function mappingFile(name: string): ApplyIndexFile {
  return {
    name,
    body: JSON.stringify({ mappings: { properties: { id: { type: 'keyword' }, note: { type: 'text' } } } }),
  };
}

function run(probe: FakeProbe, reporter = new MemoryReporter()): Promise<CheckApplyDataOutput> {
  return new CheckApplyDataUseCase({ probe, reporter }).execute({ indexPrefix: 'forge_verification_' });
}

test('применимы к обеим целям: applicable, строки сценария, только чтения порта', async () => {
  const probe = new FakeProbe();
  probe.files = [mappingFile('customer')];
  const reporter = new MemoryReporter();
  const output = await run(probe, reporter);
  assert.deepEqual(output, { status: 'applicable' });
  assert.deepEqual(reporter.outText, [
    'Цель postgresql: применимы — SQL выше будет применён.\n',
    'Будет создан индекс forge_verification_customer: id:keyword, note:text\n',
    'Цель opensearch: Index JSON разбирается и описывает mapping, цель пуста — данные наката применимы; ' +
      'проверка статическая: штатного dry-run у цели нет.\n',
    'Сверка 2: данные наката применимы к обеим целям.\n',
  ]);
  assert.deepEqual(reporter.errText, []);
  assert.deepEqual(probe.calls, ['readIndexFiles', 'readMappingFiles', 'requireDatabase', 'previewMigrations', 'listIndices']);
});

test('отказ пробы Liquibase с маркером — неприменимы, причина в stderr', async () => {
  const probe = new FakeProbe();
  probe.files = [mappingFile('customer')];
  probe.preview = { code: 1, output: 'Validation Failed: 1 changeset had errors' };
  const reporter = new MemoryReporter();
  const output = await run(probe, reporter);
  assert.deepEqual(output, { status: 'not-applicable' });
  assert.match(
    reporter.errText.join(''),
    /Цель postgresql: данные наката не применимы — liquibase update-sql дал код 1\.\nValidation Failed/,
  );
  assert.match(reporter.errText.join(''), /Сверка 2: данные наката не применимы к целям\./);
});

test('отказ пробы без маркеров — ошибка окружения с кодом', async () => {
  const probe = new FakeProbe();
  probe.preview = { code: 1, output: 'Connection refused: jdbc:postgresql://…' };
  await assert.rejects(run(probe), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /liquibase update-sql дал код 1/);
    return true;
  });
});

test('Index JSON не разбирается — цель opensearch неприменима с именем', async () => {
  const probe = new FakeProbe();
  probe.files = [{ name: 'order', body: '{"mappings": ' }];
  const reporter = new MemoryReporter();
  const output = await run(probe, reporter);
  assert.deepEqual(output, { status: 'not-applicable' });
  assert.match(reporter.errText.join(''), /forge_verification_order: Index JSON не разбирается — /);
});

test('нет mappings.properties — цель opensearch неприменима с именем', async () => {
  const probe = new FakeProbe();
  probe.files = [{ name: 'order', body: '{"settings": {}}' }];
  const reporter = new MemoryReporter();
  const output = await run(probe, reporter);
  assert.deepEqual(output, { status: 'not-applicable' });
  assert.match(reporter.errText.join(''), /forge_verification_order: в Index JSON нет mappings\.properties/);
});

test('индекс уже есть — цель opensearch неприменима с именем', async () => {
  const probe = new FakeProbe();
  probe.files = [mappingFile('customer')];
  probe.indices = ['forge_verification_customer'];
  const reporter = new MemoryReporter();
  const output = await run(probe, reporter);
  assert.deepEqual(output, { status: 'not-applicable' });
  assert.match(
    reporter.errText.join(''),
    /forge_verification_customer: индекс уже есть в Проверочной базе данных/,
  );
});

test('нет Данных наката — ошибка окружения порта уходит как есть', async () => {
  const probe = new FakeProbe();
  probe.failReadWith = new EnvironmentError(
    'Нет данных наката — сначала выведите их задачей model-apply-data: …',
  );
  await assert.rejects(run(probe), /Нет данных наката/);
});

test('база не подготовлена — ошибка окружения порта уходит как есть', async () => {
  const probe = new FakeProbe();
  probe.failRequireWith = new EnvironmentError(
    'База forge_verification недоступна: выполните подготовку Проверочной базы данных (prepare). Причина: …',
  );
  await assert.rejects(run(probe), /выполните подготовку/);
});

// Задача 4.3: Сверка 2 с базовым комплектом — цель на базовой Версии модели.

function runWithBaseKit(probe: FakeProbe, baseKitIndices: readonly string[], reporter = new MemoryReporter()): Promise<CheckApplyDataOutput> {
  return new CheckApplyDataUseCase({ probe, reporter }).execute({
    indexPrefix: 'forge_verification_',
    baseKitIndices,
  });
}

test('цель на базовой Версии модели: индексы базового комплекта на месте, применимо', async () => {
  const probe = new FakeProbe();
  probe.files = [mappingFile('customer'), mappingFile('shipment')];
  probe.mappings = [{ name: 'customer', body: '{"properties":{"vip":{"type":"boolean"}}}' }];
  probe.indices = ['forge_verification_customer'];
  const reporter = new MemoryReporter();
  const output = await runWithBaseKit(probe, ['customer'], reporter);
  assert.deepEqual(output, { status: 'applicable' });
  const text = reporter.outText.join('');
  assert.match(text, /Индекс forge_verification_customer существует — будет дополнен mapping/);
  assert.match(text, /Будет создан индекс forge_verification_shipment/);
  assert.match(text, /Дополнение mapping forge_verification_customer/);
  assert.match(text, /цель на базовой Версии модели/);
});

test('индекс вне базового комплекта — цель opensearch неприменима с именем', async () => {
  const probe = new FakeProbe();
  probe.files = [mappingFile('customer')];
  probe.indices = ['forge_verification_customer', 'forge_verification_alien'];
  const reporter = new MemoryReporter();
  const output = await runWithBaseKit(probe, ['customer'], reporter);
  assert.deepEqual(output, { status: 'not-applicable' });
  assert.match(
    reporter.errText.join(''),
    /forge_verification_alien: индекс вне базового комплекта/,
  );
});

test('дополнение mapping не разбирается — цель opensearch неприменима', async () => {
  const probe = new FakeProbe();
  probe.files = [mappingFile('customer')];
  probe.mappings = [{ name: 'customer', body: '{не json' }];
  const reporter = new MemoryReporter();
  const output = await runWithBaseKit(probe, ['customer'], reporter);
  assert.deepEqual(output, { status: 'not-applicable' });
  assert.match(reporter.errText.join(''), /forge_verification_customer: дополнение mapping не разбирается/);
});
