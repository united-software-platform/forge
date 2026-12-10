// Задача 4.2: сценарий создания Наряда — Намерение непусто, неизвестный
// аргумент отклоняется с именем, database и index_prefix — по правилам
// Наката, project — путь внутри workspace без .., max_attempts — целое
// положительное, умолчания как у процесса.

import test from 'node:test';
import assert from 'node:assert/strict';
import { CreateWorkOrderUseCase } from '../../../src/data-model/work-orders/application/create-work-order.ts';
import { MemoryWorkOrderFiles, SequentialIds } from './fakes.ts';

interface Created {
  status: string;
  id?: string;
  reason?: string;
}

async function create(intent: unknown, args: Readonly<Record<string, unknown>>): Promise<Created> {
  const files = new MemoryWorkOrderFiles();
  const useCase = new CreateWorkOrderUseCase({ store: files, repository: files, ids: new SequentialIds() });
  const output = await useCase.execute({ intent, arguments: args });
  return { status: output.status, ...(output.status === 'created' ? { id: output.id } : { reason: output.reason }) };
}

test('создание: непустое Намерение — Наряд «создан» с умолчаниями процесса', async () => {
  const files = new MemoryWorkOrderFiles();
  const useCase = new CreateWorkOrderUseCase({ store: files, repository: files, ids: new SequentialIds() });
  const output = await useCase.execute({ intent: 'Модель заказов', arguments: {} });
  assert.equal(output.status, 'created');
  if (output.status !== 'created') return;

  const record = await files.load(output.id);
  assert.equal(record?.state, 'created');
  assert.equal(record?.intent, 'Модель заказов');
  assert.deepEqual(record?.arguments, {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: false,
  });
});

test('создание: переданные аргументы заменяют умолчания', async () => {
  const output = await create('Намерение', { database: 'forge_verification_kwork', max_attempts: 5, insecure_tls: true });
  assert.equal(output.status, 'created');
});

test('Намерение пусто — отказ', async () => {
  const output = await create('   ', {});
  assert.equal(output.status, 'refused');
  assert.match(output.reason ?? '', /Намерение пусто/);
});

test('неизвестный аргумент — отказ с именем', async () => {
  const output = await create('Намерение', { databse: 'forge_verification' });
  assert.equal(output.status, 'refused');
  assert.match(output.reason ?? '', /databse/);
});

test('database вне правила — отказ называет правило', async () => {
  for (const database of ['main', 'Forge_Verification', 'forge_verification-Orders', 'forge_verification_ОЙ']) {
    const output = await create('Намерение', { database });
    assert.equal(output.status, 'refused', database);
    assert.match(output.reason ?? '', /database/);
  }
  assert.equal((await create('Намерение', { database: 'forge_verification_orders_2' })).status, 'created');
});

test('index_prefix вне правила — отказ называет правило', async () => {
  const output = await create('Намерение', { index_prefix: 'orders_' });
  assert.equal(output.status, 'refused');
  assert.match(output.reason ?? '', /index_prefix/);
  assert.equal((await create('Намерение', { index_prefix: 'forge_verification_orders-2_' })).status, 'created');
});

test('project с .. — отказ', async () => {
  const output = await create('Намерение', { project: '../outside/project' });
  assert.equal(output.status, 'refused');
  assert.match(output.reason ?? '', /project/);
});

test('max_attempts не целое положительное — отказ', async () => {
  assert.match((await create('Намерение', { max_attempts: 0 })).reason ?? '', /max_attempts/);
  assert.match((await create('Намерение', { max_attempts: 2.5 })).reason ?? '', /max_attempts/);
  assert.match((await create('Намерение', { max_attempts: 'три' })).reason ?? '', /max_attempts/);
});

test('insecure_tls не логическое — отказ', async () => {
  assert.match((await create('Намерение', { insecure_tls: 'yes' })).reason ?? '', /insecure_tls/);
});
