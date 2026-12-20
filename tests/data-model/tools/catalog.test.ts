// Задача 2.1: каталог инструментов — на каждое имя закрытого перечня есть
// определение; строгие схемы отвергают неизвестный аргумент, цель mysql
// и пустой перечень значений; построители собирают команды таблицы D4.

import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_CATALOG, toolDefinitions } from '../../../src/data-model/tools/infrastructure/catalog.ts';
import { TOOL_NAMES } from '../../../src/data-model/tools/domain/tool.ts';
import type { ToolCall } from '../../../src/data-model/tools/application/contracts.ts';

test('на каждое имя перечня есть определение, без повторов', () => {
  assert.equal(TOOL_CATALOG.length, TOOL_NAMES.length);
  const names = TOOL_CATALOG.map((definition) => definition.name);
  assert.deepEqual([...names].sort(), [...TOOL_NAMES].sort());
  assert.equal(new Set(names).size, TOOL_NAMES.length);
});

test('поиск по имени: свой — найден, чужой — undefined', () => {
  assert.equal(toolDefinitions.find('model_check')?.name, 'model_check');
  assert.equal(toolDefinitions.find('create_work_order'), undefined);
});

test('описания модуля и Версионирования — без файла конфигурации целей и без номера Версии модели', () => {
  // Задача 6.1 изменения s3-layout-4: конфигурация целей упразднена, Версия
  // модели отождествляется суммой манифеста — описания зовут сумму, не номер.
  for (const name of ['model_init', 'read_draft', 'model_versioning_open', 'model_versioning_publish']) {
    const definition = toolDefinitions.find(name);
    assert.notEqual(definition, undefined, name);
    const text = `${definition?.title} ${definition?.description}`;
    assert.equal(/forge\.yaml|конфигураци/i.test(text), false, `${name}: ${text}`);
    assert.equal(/\bномер/.test(text), false, `${name}: ${text}`);
  }
  assert.match(toolDefinitions.find('model_versioning_open')?.description ?? '', /сумму манифеста базовой Версии модели/);
  assert.match(toolDefinitions.find('model_versioning_publish')?.description ?? '', /сумму манифеста/);
});

function parse(name: string, args: unknown): ToolCall {
  const definition = toolDefinitions.find(name);
  if (definition === undefined) {
    throw new Error(`нет определения: ${name}`);
  }
  return definition.parseArguments(args);
}

test('неизвестный аргумент отвергается с именем аргумента', () => {
  const call = parse('model_check', { project: 'p', extra: 1 });
  assert.equal(call.kind, 'invalid');
  if (call.kind === 'invalid') {
    assert.match(call.reason, /extra/);
  }
});

test('цель mysql отвергается — допустимые postgresql и opensearch', () => {
  const call = parse('model_db_verify', { project: 'p', target: 'mysql' });
  assert.equal(call.kind, 'invalid');
  if (call.kind === 'invalid') {
    assert.match(call.reason, /target/);
  }
});

test('пустой перечень значений перечисления отвергается', () => {
  const call = parse('model_add_enum', { project: 'p', enum: 'Status', values: [] });
  assert.equal(call.kind, 'invalid');
  if (call.kind === 'invalid') {
    assert.match(call.reason, /values/);
  }
});

test('построители собирают команды таблицы дословно', () => {
  // Задача 9.1 изменения s3-layout-3: init — без аргумента пакета, открытие —
  // с проектом-потребителем.
  assert.deepEqual(parse('model_init', { project: 'models/kwork' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/data-modeling/cli.ts',
      args: ['models/kwork', 'init'],
      timeoutMs: 120_000,
    },
    insecureTls: false,
    paths: ['models/kwork'],
  });
  const withPackage = parse('model_init', { project: 'models/kwork', package: 'kwork.orders' });
  assert.equal(withPackage.kind, 'invalid', 'аргумент пакета вне схемы');
  if (withPackage.kind === 'invalid') {
    assert.match(withPackage.reason, /package/);
  }

  assert.deepEqual(
    parse('model_add_attribute', {
      project: 'models/kwork',
      entity: 'Customer',
      attribute: 'birth_date',
      type: 'Date',
      optional: true,
    }),
    {
      kind: 'command',
      command: {
        script: 'src/data-model/data-modeling/cli.ts',
        args: ['models/kwork', 'add-attribute', 'Customer', 'birth_date:Date', '--optional'],
        timeoutMs: 120_000,
      },
      insecureTls: false,
      paths: ['models/kwork'],
    },
  );

  assert.deepEqual(
    parse('model_add_attribute', { project: 'p', entity: 'E', attribute: 'a', type: 'string' }),
    {
      kind: 'command',
      command: {
        script: 'src/data-model/data-modeling/cli.ts',
        args: ['p', 'add-attribute', 'E', 'a:string'],
        timeoutMs: 120_000,
      },
      insecureTls: false,
      paths: ['p'],
    },
  );

  assert.deepEqual(parse('model_add_enum', { project: 'p', enum: 'Status', values: ['NEW', 'DONE'] }), {
    kind: 'command',
    command: {
      script: 'src/data-model/data-modeling/cli.ts',
      args: ['p', 'add-enum', 'Status', 'NEW', 'DONE'],
      timeoutMs: 120_000,
    },
    insecureTls: false,
    paths: ['p'],
  });

  assert.deepEqual(parse('model_apply_data_output', { project: 'models/kwork' }), {
    kind: 'command',
    command: { script: 'src/data-model/apply/cli.ts', args: ['models/kwork'], timeoutMs: 120_000 },
    insecureTls: false,
    paths: ['models/kwork'],
  });

  assert.deepEqual(parse('model_apply_data_export', { project: 'p', dest: '.tmp/kit' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/apply/cli.ts',
      args: ['p', 'export', '--dest', '.tmp/kit'],
      timeoutMs: 120_000,
    },
    insecureTls: false,
    paths: ['p', '.tmp/kit'],
  });

  assert.deepEqual(
    parse('model_apply_data_check', {
      project: 'p',
      database: 'forge_verification_kwork',
      index_prefix: 'forge_verification_kwork_',
      insecure_tls: true,
    }),
    {
      kind: 'command',
      command: {
        script: 'src/data-model/verification/cli.ts',
        args: ['p', 'check-apply-data', '--database', 'forge_verification_kwork', '--index-prefix', 'forge_verification_kwork_'],
        timeoutMs: 600_000,
      },
      insecureTls: true,
      paths: ['p'],
    },
  );

  assert.deepEqual(
    parse('model_apply_data_check', { project: 'p' }),
    {
      kind: 'command',
      command: {
        script: 'src/data-model/verification/cli.ts',
        args: ['p', 'check-apply-data'],
        timeoutMs: 600_000,
      },
      insecureTls: false,
      paths: ['p'],
    },
    'необязательные координаты заданы — умолчания живут в команде',
  );

  assert.deepEqual(parse('model_db_verify', { project: 'p', target: 'opensearch', index_prefix: 'x_' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/verification/cli.ts',
      args: ['p', '--target', 'opensearch', '--index-prefix', 'x_'],
      timeoutMs: 120_000,
    },
    insecureTls: false,
    paths: ['p'],
  });

  assert.deepEqual(
    parse('verification_database_prepare', { database: 'forge_verification_kwork', insecure_tls: true }),
    {
      kind: 'command',
      command: {
        script: 'src/data-model/apply/cli.ts',
        args: ['prepare', '--database', 'forge_verification_kwork'],
        timeoutMs: 120_000,
      },
      insecureTls: true,
      paths: [],
    },
  );

  assert.deepEqual(parse('verification_database_apply', { project: 'p', index_prefix: 'forge_verification_' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/apply/cli.ts',
      args: ['p', 'apply', '--index-prefix', 'forge_verification_'],
      timeoutMs: 600_000,
    },
    insecureTls: false,
    paths: ['p'],
  });

  assert.deepEqual(parse('verification_database_clean', {}), {
    kind: 'command',
    command: { script: 'src/data-model/apply/cli.ts', args: ['clean'], timeoutMs: 120_000 },
    insecureTls: false,
    paths: [],
  });

  assert.deepEqual(parse('read_draft', { project: 'p' }), { kind: 'read-draft', project: 'p' });
  assert.deepEqual(parse('read_apply_data', { project: 'p' }), { kind: 'read-apply-data', project: 'p' });

  // Задача 2.2 изменения model-change-delivery: комплект — удалённая форма экспорта документом.
  assert.deepEqual(parse('read_apply_data_kit', { project: 'p' }), {
    kind: 'command',
    command: { script: 'src/data-model/apply/cli.ts', args: ['p', 'export', '--stdout'], timeoutMs: 120_000 },
    insecureTls: false,
    paths: ['p'],
  });

  // Задача 5.1 изменения model-versioning: по инструменту на подкоманду
  // процесса; пути save, publish и clean — под правилом корня.
  assert.deepEqual(parse('model_versioning_open', { project: 'experience', model: 'kwork' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/versioning/cli.ts',
      args: ['open', '--project', 'experience', '--model', 'kwork'],
      timeoutMs: 120_000,
    },
    insecureTls: false,
    paths: [],
  });

  assert.deepEqual(parse('model_versioning_save', { project: '.tmp/model-work/c-1' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/versioning/cli.ts',
      args: ['save', '--work', '.tmp/model-work/c-1'],
      timeoutMs: 120_000,
    },
    insecureTls: false,
    paths: ['.tmp/model-work/c-1'],
  });

  assert.deepEqual(parse('model_versioning_publish', { project: '.tmp/model-work/c-1' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/versioning/cli.ts',
      args: ['publish', '--work', '.tmp/model-work/c-1'],
      timeoutMs: 600_000,
    },
    insecureTls: false,
    paths: ['.tmp/model-work/c-1'],
  });

  assert.deepEqual(parse('model_versioning_clean', { project: '.tmp/model-work/c-1' }), {
    kind: 'command',
    command: {
      script: 'src/data-model/versioning/cli.ts',
      args: ['clean', '--work', '.tmp/model-work/c-1'],
      timeoutMs: 120_000,
    },
    insecureTls: false,
    paths: ['.tmp/model-work/c-1'],
  });
});

// Задача 6.1: необязательный аргумент base_kit — каталог комплекта базовой
// Версии модели; в команде только когда задан, попадает в правило пути.

test('base_kit: вывод дополнений передаёт каталог базового комплекта', () => {
  assert.deepEqual(
    parse('model_apply_data_output', { project: 'p', base_kit: '.tmp/model-work/c-1/base/kit' }),
    {
      kind: 'command',
      command: {
        script: 'src/data-model/apply/cli.ts',
        args: ['p', '--base-kit', '.tmp/model-work/c-1/base/kit'],
        timeoutMs: 120_000,
      },
      insecureTls: false,
      paths: ['p', '.tmp/model-work/c-1/base/kit'],
    },
  );
  // Не задан — команды прежние, без флага.
  assert.deepEqual(parse('model_apply_data_output', { project: 'p' }).kind, 'command');
});

test('base_kit: экспорт накопительного комплекта и Сверка 2 с базовым комплектом', () => {
  assert.deepEqual(
    parse('model_apply_data_export', { project: 'p', dest: '.tmp/kit', base_kit: 'b' }),
    {
      kind: 'command',
      command: {
        script: 'src/data-model/apply/cli.ts',
        args: ['p', 'export', '--dest', '.tmp/kit', '--base-kit', 'b'],
        timeoutMs: 120_000,
      },
      insecureTls: false,
      paths: ['p', '.tmp/kit', 'b'],
    },
  );
  const check = parse('model_apply_data_check', { project: 'p', base_kit: 'b' });
  assert.equal(check.kind, 'command');
  if (check.kind === 'command') {
    assert.deepEqual(check.command.args, ['p', 'check-apply-data', '--base-kit', 'b']);
  }
});

test('base_kit: подготовка Проверочной базы данных на базовой Версии модели', () => {
  const prepare = parse('verification_database_prepare', { base_kit: 'b' });
  assert.equal(prepare.kind, 'command');
  if (prepare.kind === 'command') {
    assert.deepEqual(prepare.command.args, ['prepare', '--base-kit', 'b']);
  }
});

test('base_kit: чтение комплекта документом с базовым комплектом', () => {
  const read = parse('read_apply_data_kit', { project: 'p', base_kit: 'b' });
  assert.equal(read.kind, 'command');
  if (read.kind === 'command') {
    assert.deepEqual(read.command.args, ['p', 'export', '--stdout', '--base-kit', 'b']);
  }
});
