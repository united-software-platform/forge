// Задачи 2.2–2.5: сценарии Наката в Проверочную базу данных на подставных
// портах — ping (доступность без изменений), prepare (службы раньше базы,
// пересоздание, пустота), apply (Liquibase и индексы, отказы по правилу
// Домена), clean (удаление и проверка пустоты). Итоговые строки сверяются
// точно — их читает стоп-знак 2 Рабочего процесса.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { PingVerificationDatabaseUseCase } from '../../../src/data-model/apply/application/ping-verification-database.ts';
import { PrepareVerificationDatabaseUseCase } from '../../../src/data-model/apply/application/prepare-verification-database.ts';
import { ApplyToVerificationDatabaseUseCase } from '../../../src/data-model/apply/application/apply-to-verification-database.ts';
import { CleanVerificationDatabaseUseCase } from '../../../src/data-model/apply/application/clean-verification-database.ts';
import {
  VerificationDatabaseName,
  VerificationIndexPrefix,
} from '../../../src/data-model/apply/domain/verification-database.ts';
import type {
  ApplyDataSource,
  ApplyDataFiles,
  IndexFile,
  Migrations,
  MigrationCommand,
  RunOutput,
  SearchIndices,
  VerificationDatabase,
  VerificationRunInput,
} from '../../../src/data-model/apply/application/contracts.ts';
import type { MigrationRun } from '../../../src/data-model/apply/domain/migration-failure.ts';

class MemoryOutput implements RunOutput {
  readonly outText: string[] = [];
  readonly errText: string[] = [];

  out(text: string): void {
    this.outText.push(text);
  }

  err(text: string): void {
    this.errText.push(text);
  }
}

type DatabaseAction = 'checkConnection' | 'requireTarget' | 'recreate' | 'drop' | 'absent';

class FakeDatabase implements VerificationDatabase {
  readonly calls: DatabaseAction[] = [];
  failWith: Partial<Record<DatabaseAction, Error>> = {};
  absentResult = true;

  async checkConnection(): Promise<void> {
    this.calls.push('checkConnection');
    this.raise('checkConnection');
  }

  async requireTarget(): Promise<void> {
    this.calls.push('requireTarget');
    this.raise('requireTarget');
  }

  async recreate(): Promise<void> {
    this.calls.push('recreate');
    this.raise('recreate');
  }

  async drop(): Promise<void> {
    this.calls.push('drop');
    this.raise('drop');
  }

  async absent(): Promise<boolean> {
    this.calls.push('absent');
    this.raise('absent');
    return this.absentResult;
  }

  private raise(action: DatabaseAction): void {
    const error = this.failWith[action];
    if (error !== undefined) {
      throw error;
    }
  }
}

type IndicesAction = 'list' | 'remove' | 'create' | 'applyMapping';

class FakeIndices implements SearchIndices {
  readonly calls: IndicesAction[] = [];
  existing: readonly string[] = [];
  failListWith: Error | undefined;
  failRemoveWith: Error | undefined;
  failCreateWith: Error | undefined;
  failMappingWith: Error | undefined;
  removed: readonly string[] = [];
  created: readonly string[] = [];
  mapped: readonly string[] = [];

  async list(): Promise<readonly string[]> {
    this.calls.push('list');
    if (this.failListWith !== undefined) {
      throw this.failListWith;
    }
    return this.existing;
  }

  async remove(indexName: string): Promise<void> {
    this.calls.push('remove');
    if (this.failRemoveWith !== undefined) {
      throw this.failRemoveWith;
    }
    this.removed = [...this.removed, indexName];
    this.existing = this.existing.filter((name) => name !== indexName);
  }

  async create(indexName: string): Promise<void> {
    this.calls.push('create');
    if (this.failCreateWith !== undefined) {
      throw this.failCreateWith;
    }
    this.created = [...this.created, indexName];
  }

  async applyMapping(indexName: string): Promise<void> {
    this.calls.push('applyMapping');
    if (this.failMappingWith !== undefined) {
      throw this.failMappingWith;
    }
    this.mapped = [...this.mapped, indexName];
  }
}

class FakeMigrations implements Migrations {
  readonly commands: MigrationCommand[] = [];
  result: MigrationRun = { code: 0, output: '' };

  async run(command: MigrationCommand): Promise<MigrationRun> {
    this.commands.push(command);
    return this.result;
  }
}

class FakeDataSource implements ApplyDataSource {
  files: readonly IndexFile[] = [];
  mappings: readonly IndexFile[] = [];
  failWith: Error | undefined;

  async read(): Promise<ApplyDataFiles> {
    if (this.failWith !== undefined) {
      throw this.failWith;
    }
    return { indices: this.files, mappings: this.mappings };
  }
}

function input(): VerificationRunInput {
  return {
    database: VerificationDatabaseName.from('forge_verification'),
    indexPrefix: VerificationIndexPrefix.from('forge_verification_'),
    postgresqlPort: 5432,
    opensearchPort: 9200,
  };
}

function indicesFiles(): readonly IndexFile[] {
  return [
    { name: 'customer', body: '{"mappings":{"properties":{"id":{"type":"keyword"}}}}' },
    { name: 'order', body: '{"mappings":{"properties":{"id":{"type":"keyword"}}}}' },
  ];
}

test('ping: обе службы на связи — done и строка сценария с портами', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  const run = await new PingVerificationDatabaseUseCase({ database, indices, output }).execute(input());
  assert.deepEqual(run, { status: 'done' });
  assert.deepEqual(output.outText, [
    'Службы доступны: PostgreSQL (порт 5432) и OpenSearch (порт 9200) отвечают, секреты заданы.\n',
  ]);
  assert.deepEqual(output.errText, []);
  // Ничего не менялось: у портов нет изменяющих вызовов.
  assert.deepEqual(database.calls, ['checkConnection']);
  assert.deepEqual(indices.calls, ['list']);
});

test('ping: недоступный PostgreSQL — ошибка окружения с именем службы, портом и причиной', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  database.failWith.checkConnection = new EnvironmentError(
    'Служба PostgreSQL (порт 5432) недоступна: поднимите окружение задачей mise run env-up. Причина: connect ECONNREFUSED',
  );
  const indices = new FakeIndices();
  await assert.rejects(
    new PingVerificationDatabaseUseCase({ database, indices, output }).execute(input()),
    (error: unknown) => {
      assert.ok(error instanceof EnvironmentError);
      assert.match(error.message, /PostgreSQL \(порт 5432\)/);
      assert.match(error.message, /ECONNREFUSED/);
      return true;
    },
  );
  assert.deepEqual(indices.calls, [], 'до OpenSearch дело не дошло');
});

test('prepare: службы раньше базы, пересоздание, пустота — done со строкой сценария', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  indices.existing = ['forge_verification_order'];
  const run = await new PrepareVerificationDatabaseUseCase({ database, indices, output }).execute(input());
  assert.deepEqual(run, { status: 'done' });
  assert.equal(database.calls.indexOf('checkConnection') < database.calls.indexOf('recreate'), true);
  assert.equal(indices.calls.indexOf('list') < database.calls.indexOf('recreate'), true, 'службы раньше базы');
  assert.deepEqual(indices.removed, ['forge_verification_order']);
  assert.deepEqual(output.outText, [
    'Проверочная база данных пустая: PostgreSQL — база forge_verification создана заново; ' +
      'OpenSearch — индексов с префиксом forge_verification_ нет.\n',
  ]);
});

test('prepare: недоступная служба — база нетронута', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  indices.failListWith = new EnvironmentError('Служба OpenSearch (порт 9200) недоступна: …');
  await assert.rejects(
    new PrepareVerificationDatabaseUseCase({ database, indices, output }).execute(input()),
    EnvironmentError,
  );
  assert.deepEqual(database.calls, ['checkConnection'], 'до пересоздания дело не дошло');
});

test('prepare: неудалённый индекс — ошибка окружения с именем', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  indices.existing = ['forge_verification_order'];
  indices.failRemoveWith = new Error('HTTP 500Boom');
  await assert.rejects(
    new PrepareVerificationDatabaseUseCase({ database, indices, output }).execute(input()),
    /Индекс forge_verification_order не удалён при подготовке: HTTP 500Boom/,
  );
});

test('apply: успех — обе цели применены, итоговая строка сценария', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  const migrations = new FakeMigrations();
  const dataSource = new FakeDataSource();
  dataSource.files = indicesFiles();
  const run = await new ApplyToVerificationDatabaseUseCase({
    database,
    indices,
    migrations,
    dataSource,
    output,
  }).execute(input());
  assert.deepEqual(run, { status: 'done' });
  assert.deepEqual(migrations.commands, ['update'], 'реляционная цель первой');
  assert.deepEqual(indices.created, ['forge_verification_customer', 'forge_verification_order']);
  assert.deepEqual(output.outText, [
    'Цель postgresql: данные наката применены в базу forge_verification.\n',
    'Данные наката применены ко всем целям: PostgreSQL — база forge_verification; OpenSearch — индексов создано: 2, пропущено: 0, mapping дополнено: 0.\n',
  ]);
});

test('apply: неприменимость Liquibase — not-applied, индексы не создаются', async () => {
  const output = new MemoryOutput();
  const indices = new FakeIndices();
  const migrations = new FakeMigrations();
  migrations.result = { code: 1, output: 'Validation Failed: changelog' };
  const dataSource = new FakeDataSource();
  dataSource.files = indicesFiles();
  const run = await new ApplyToVerificationDatabaseUseCase({
    database: new FakeDatabase(),
    indices,
    migrations,
    dataSource,
    output,
  }).execute(input());
  assert.deepEqual(run, { status: 'not-applied' });
  assert.match(output.errText.join(''), /Цель postgresql: liquibase update дал код 1\.\nValidation Failed: changelog/);
  assert.deepEqual(indices.created, [], 'после отказа Liquibase индексы не создаются');
});

test('apply: среда Liquibase — ошибка окружения с кодом отказа', async () => {
  const output = new MemoryOutput();
  const migrations = new FakeMigrations();
  migrations.result = { code: 1, output: 'Connection refused: jdbc:postgresql://…' };
  const run = new ApplyToVerificationDatabaseUseCase({
    database: new FakeDatabase(),
    indices: new FakeIndices(),
    migrations,
    dataSource: new FakeDataSource(),
    output,
  }).execute(input());
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /liquibase update дал код 1/);
    return true;
  });
});

test('apply: отказ OpenSearch — not-applied, реляционная цель применена', async () => {
  const output = new MemoryOutput();
  const indices = new FakeIndices();
  indices.failCreateWith = new Error('HTTP 400invalid mapping');
  const dataSource = new FakeDataSource();
  dataSource.files = indicesFiles();
  const run = await new ApplyToVerificationDatabaseUseCase({
    database: new FakeDatabase(),
    indices,
    migrations: new FakeMigrations(),
    dataSource,
    output,
  }).execute(input());
  assert.deepEqual(run, { status: 'not-applied' });
  assert.match(
    output.errText.join(''),
    /Цель postgresql применена; цель opensearch: схема индекса forge_verification_customer не применилась — HTTP 400invalid mapping/,
  );
});

test('clean: пустая Проверочная база данных — done со строкой сценария', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  const run = await new CleanVerificationDatabaseUseCase({ database, indices, output }).execute(input());
  assert.deepEqual(run, { status: 'done' });
  assert.deepEqual(output.outText, [
    'Проверочная база данных пустая: база forge_verification удалена; индексов с префиксом forge_verification_ нет.\n',
  ]);
});

test('clean: оставшаяся база — not-applied с именем', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  database.absentResult = false;
  const run = await new CleanVerificationDatabaseUseCase({ database, indices: new FakeIndices(), output }).execute(input());
  assert.deepEqual(run, { status: 'not-applied' });
  assert.match(output.errText.join(''), /База forge_verification не удалена/);
});

test('clean: оставшиеся индексы — not-applied с именами', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  indices.failRemoveWith = new Error('HTTP 500Boom');
  indices.existing = ['forge_verification_order', 'forge_verification_customer'];
  const run = await new CleanVerificationDatabaseUseCase({ database, indices, output }).execute(input());
  assert.deepEqual(run, { status: 'not-applied' });
  assert.match(output.errText.join(''), /Индекс forge_verification_order не удалён: HTTP 500Boom/);
});

// Задачи 4.1–4.2: подготовка с базовым комплектом приводит цель к базовой
// Версии модели; Накат создаёт только отсутствующие индексы и применяет
// дополнения mapping.

test('prepare с базовым комплектом: цель приведена к базовой Версии модели', async () => {
  const output = new MemoryOutput();
  const database = new FakeDatabase();
  const indices = new FakeIndices();
  const baseKitMigrations = new FakeMigrations();
  const run = await new PrepareVerificationDatabaseUseCase({
    database,
    indices,
    output,
    baseKitMigrations,
  }).execute({
    ...input(),
    baseKit: {
      changelogFile: 'base-kit/changelogs/root-changelog.xml',
      indices: [
        { name: 'customer', body: '{"mappings":{}}' },
        { name: 'order', body: '{"mappings":{}}' },
      ],
    },
  });
  assert.deepEqual(run, { status: 'done' });
  assert.deepEqual(baseKitMigrations.commands, ['update'], 'changeset базового комплекта применены');
  assert.deepEqual(indices.created, ['forge_verification_customer', 'forge_verification_order']);
  assert.match(output.outText.join(''), /Проверочная база данных приведена к базовой Версии модели/);
});

test('prepare с базовым комплектом: отказ применения — ошибка окружения с выводом', async () => {
  const output = new MemoryOutput();
  const indices = new FakeIndices();
  const baseKitMigrations = new FakeMigrations();
  baseKitMigrations.result = { code: 1, output: 'Liquibase refused' };
  await assert.rejects(
    new PrepareVerificationDatabaseUseCase({
      database: new FakeDatabase(),
      indices,
      output,
      baseKitMigrations,
    }).execute({
      ...input(),
      baseKit: {
        changelogFile: 'base-kit/changelogs/root-changelog.xml',
        indices: [],
      },
    }),
    /Базовый комплект не применился: liquibase update дал код 1/,
  );
  assert.deepEqual(indices.created, [], 'после отказа Liquibase индексы не создаются');
});

test('apply: существующий индекс пропущен, дополнение mapping применено', async () => {
  const output = new MemoryOutput();
  const indices = new FakeIndices();
  indices.existing = ['forge_verification_customer'];
  const dataSource = new FakeDataSource();
  dataSource.files = indicesFiles();
  dataSource.mappings = [{ name: 'customer', body: '{"properties":{"vip":{"type":"boolean"}}}' }];
  const run = await new ApplyToVerificationDatabaseUseCase({
    database: new FakeDatabase(),
    indices,
    migrations: new FakeMigrations(),
    dataSource,
    output,
  }).execute(input());
  assert.deepEqual(run, { status: 'done' });
  assert.deepEqual(indices.created, ['forge_verification_order'], 'создан только отсутствующий');
  assert.deepEqual(indices.mapped, ['forge_verification_customer'], 'mapping дополнен у существующего');
  const text = output.outText.join('');
  assert.match(text, /индекс forge_verification_customer уже существует — пропущен/);
  assert.match(text, /mapping дополнено: 1/);
});

test('apply: отказ дополнения mapping — not-applied, реляционная цель применена', async () => {
  const output = new MemoryOutput();
  const indices = new FakeIndices();
  indices.failMappingWith = new Error('HTTP 400 conflict');
  const dataSource = new FakeDataSource();
  dataSource.files = indicesFiles();
  dataSource.mappings = [{ name: 'customer', body: '{"properties":{"vip":{"type":"boolean"}}}' }];
  const run = await new ApplyToVerificationDatabaseUseCase({
    database: new FakeDatabase(),
    indices,
    migrations: new FakeMigrations(),
    dataSource,
    output,
  }).execute(input());
  assert.deepEqual(run, { status: 'not-applied' });
  assert.match(output.errText.join(''), /Цель postgresql применена; цель opensearch: дополнение mapping индекса forge_verification_customer не применилось/);
});
