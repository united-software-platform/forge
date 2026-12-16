// Задачи 1.1–1.2: чтение changeset базового комплекта и сравнение черновика
// с уже сгенерированным. Вход чтения — вывод сегодняшнего адаптера реляционной
// цели: перечень читается целиком; сценарии требований «Вывод изменённого
// черновика — только дополнения» и «Позиция нового значения перечисления —
// как в черновике».

import test from 'node:test';
import assert from 'node:assert/strict';
import { readGeneratedChangesets } from '../../../src/data-model/apply/domain/generated-changesets.ts';
import {
  compareDraftWithGenerated,
} from '../../../src/data-model/apply/domain/model-additions.ts';
import { LiquibaseChangelogAdapter } from '../../../src/data-model/apply/infrastructure/liquibase/adapter.ts';
import { VersionTimestamp } from '../../../src/data-model/apply/domain/version-timestamp.ts';
import { buildModel } from '../../../src/data-model/index.ts';
import type { ModelSource, SourceField, SourceMessage } from '../../../src/data-model/index.ts';

/** Поле proto без optional. */
function field(name: string, number: number, type: string, typeName?: string, line: number = 1): SourceField {
  return { name, number, label: 'LABEL_OPTIONAL', type, ...(typeName === undefined ? {} : { typeName }), inOneof: false, line };
}

/** Поле proto с optional — синтетический oneof. */
function optionalField(name: string, number: number, type: string, typeName?: string, line: number = 1): SourceField {
  return { ...field(name, number, type, typeName, line), proto3Optional: true, inOneof: true };
}

function idMessage(name: string): SourceMessage {
  return { name: `${name}Id`, fullName: `case.${name}Id`, line: 1, fields: [field('value', 1, 'TYPE_STRING')] };
}

/** Базовый черновик: Role (ADMIN, USER), User (id, email). */
function baseSource(
  withOptionalEmail = false,
  variant:
    | 'plain'
    | 'no-email'
    | 'int32-email'
    | 'swapped-enum'
    | 'required-is-active'
    | 'moderator'
    | 'guest-moderator' = 'plain',
): ModelSource {
  return {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          idMessage('User'),
          {
            name: 'User',
            fullName: 'case.User',
            line: 10,
            fields: [
              field('id', 1, 'TYPE_MESSAGE', '.case.UserId', 11),
              ...(variant === 'no-email'
                ? []
                : [
                    variant === 'int32-email'
                      ? field('email', 2, 'TYPE_INT32', undefined, 12)
                      : withOptionalEmail
                        ? optionalField('email', 2, 'TYPE_STRING', undefined, 12)
                        : field('email', 2, 'TYPE_STRING', undefined, 12),
                  ]),
              field('role', 3, 'TYPE_ENUM', '.case.Role', 13),
              ...(variant === 'required-is-active' ? [field('is_active', 4, 'TYPE_BOOL', undefined, 13)] : []),
            ],
          },
        ],
        enums: [
          {
            name: 'Role',
            fullName: 'case.Role',
            line: 3,
            values: enumValues(variant),
          },
        ],
      },
    ],
  };
}

/** Вывод базового черновика адаптером — changeset базового комплекта. */
function renderedBase(): { readonly files: ReturnType<LiquibaseChangelogAdapter['render']>; readonly source: ModelSource } {
  const source = baseSource();
  const { model } = buildModel(source);
  const adapter = new LiquibaseChangelogAdapter();
  const files = adapter.render(model, { schema: 'public' }, VersionTimestamp.fromDigits('20261209001500'));
  return { files, source };
}

/** Значения перечисления Role по варианту фабрики. */
function enumValues(
  variant:
    | 'plain'
    | 'no-email'
    | 'int32-email'
    | 'swapped-enum'
    | 'required-is-active'
    | 'moderator'
    | 'guest-moderator',
): readonly { readonly name: string; readonly number: number }[] {
  const base = [
    { name: 'ROLE_UNSPECIFIED', number: 0 },
    { name: 'ROLE_ADMIN', number: 1 },
    { name: 'ROLE_USER', number: 2 },
  ];
  switch (variant) {
    case 'swapped-enum':
      return [
        { name: 'ROLE_UNSPECIFIED', number: 0 },
        { name: 'ROLE_USER', number: 1 },
        { name: 'ROLE_ADMIN', number: 2 },
      ];
    case 'moderator':
      return [...base, { name: 'ROLE_MODERATOR', number: 3 }];
    case 'guest-moderator':
      return [...base, { name: 'ROLE_GUEST', number: 3 }, { name: 'ROLE_MODERATOR', number: 4 }];
    default:
      return base;
  }
}

/** Изменённый черновик: значение GUEST между ADMIN и USER, optional is_active,
 *  новая Сущность Order со ссылкой на User. */
function changedSource(): ModelSource {
  return {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          idMessage('User'),
          {
            name: 'User',
            fullName: 'case.User',
            line: 10,
            fields: [
              field('id', 1, 'TYPE_MESSAGE', '.case.UserId', 11),
              field('email', 2, 'TYPE_STRING', undefined, 12),
              field('role', 3, 'TYPE_ENUM', '.case.Role', 13),
              optionalField('is_active', 4, 'TYPE_BOOL', undefined, 14),
            ],
          },
          idMessage('Order'),
          {
            name: 'Order',
            fullName: 'case.Order',
            line: 20,
            fields: [
              field('id', 1, 'TYPE_MESSAGE', '.case.OrderId', 21),
              field('amount', 2, 'TYPE_INT32', undefined, 22),
              field('user_id', 3, 'TYPE_MESSAGE', '.case.UserId', 23),
            ],
          },
        ],
        enums: [
          {
            name: 'Role',
            fullName: 'case.Role',
            line: 3,
            values: [
              { name: 'ROLE_UNSPECIFIED', number: 0 },
              { name: 'ROLE_ADMIN', number: 1 },
              { name: 'ROLE_GUEST', number: 2 },
              { name: 'ROLE_USER', number: 3 },
            ],
          },
        ],
      },
    ],
  };
}

test('перечень вывода адаптера читается целиком', () => {
  const { files } = renderedBase();
  const { content, violations } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  assert.deepEqual(violations, []);
  assert.deepEqual([...content.enums.keys()], ['role']);
  assert.deepEqual(content.enums.get('role')?.values, ['ROLE_ADMIN', 'ROLE_USER']);
  assert.deepEqual([...content.tables.keys()], ['user']);
  assert.deepEqual(
    content.tables.get('user')?.columns.map((column) => `${column.name}:${column.type}:${column.optional}`),
    ['id:uuid:false', 'email:text:false', 'role:role:false'],
  );
  assert.equal(content.tables.get('user')?.primaryKey, true);
  assert.equal(content.latestStamp, '20261209001700');
});

test('уже сгенерированное не повторяется: тот же черновик — дополнений нет', () => {
  const { files, source } = renderedBase();
  const { content, violations } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  assert.deepEqual(violations, []);
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'none');
});

test('дополнения выведены: значение, колонка, Сущность, mapping', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = changedSource();
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'additions');
  if (outcome.status !== 'additions') return;
  assert.deepEqual(outcome.additions.enums, []);
  assert.deepEqual(
    outcome.additions.enumValues.map((value) => `${value.typeName}:${value.value}:${value.position.kind}:${value.position.ref}`),
    ['role:ROLE_GUEST:before:ROLE_USER'],
  );
  assert.deepEqual(outcome.additions.entities.map((entity) => entity.name), ['Order']);
  assert.deepEqual(
    outcome.additions.attributes.map((addition) => `${addition.entityName}.${addition.attribute.name}:${addition.attribute.optional}`),
    ['User.is_active:true'],
  );
  assert.deepEqual(
    outcome.additions.mapping.map((addition) => `${addition.entityName}:${addition.attributes.map((a) => a.name).join(',')}`),
    ['User:is_active'],
  );
});

test('позиция значения в конце перечисления — AFTER последнего', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = baseSource(false, 'moderator');
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'additions');
  if (outcome.status !== 'additions') return;
  assert.deepEqual(
    outcome.additions.enumValues.map((value) => `${value.position.kind}:${value.position.ref}`),
    ['after:ROLE_USER'],
  );
});

test('несколько значений подряд — цепочка AFTER по черновику', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = baseSource(false, 'guest-moderator');
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'additions');
  if (outcome.status !== 'additions') return;
  assert.deepEqual(
    outcome.additions.enumValues.map((value) => `${value.value}:${value.position.kind}:${value.position.ref}`),
    ['ROLE_GUEST:after:ROLE_USER', 'ROLE_MODERATOR:after:ROLE_GUEST'],
  );
});

test('порядок существующих значений изменён — нарушение с файлом и строкой', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = baseSource(false, 'swapped-enum');
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'violations');
  if (outcome.status !== 'violations') return;
  assert.equal(outcome.violations.length, 1);
  assert.equal(outcome.violations[0].file, 'case/model.proto');
  assert.equal(outcome.violations[0].line, 3);
  assert.match(outcome.violations[0].message, /порядок значений перечисления Role/);
});

test('обязательный Атрибут существующей Сущности — нарушение', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = baseSource(false, 'required-is-active');
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'violations');
  if (outcome.status !== 'violations') return;
  assert.equal(outcome.violations.length, 1);
  assert.equal(outcome.violations[0].file, 'case/model.proto');
  assert.equal(outcome.violations[0].line, 13);
  assert.match(outcome.violations[0].message, /новый Атрибут is_active Сущности User обязателен/);
});

test('Атрибут удалён — нарушение строкой Сущности', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = baseSource(false, 'no-email');
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'violations');
  if (outcome.status !== 'violations') return;
  const violation = outcome.violations.find((item) => item.message.includes('email'));
  assert.notEqual(violation, undefined);
  assert.equal(violation?.file, 'case/model.proto');
  assert.equal(violation?.line, 10);
});

test('тип Атрибута изменён — нарушение строкой Атрибута', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = baseSource(false, 'int32-email');
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'violations');
  if (outcome.status !== 'violations') return;
  assert.equal(outcome.violations[0].file, 'case/model.proto');
  assert.equal(outcome.violations[0].line, 12);
  assert.match(outcome.violations[0].message, /тип Атрибута email Сущности User изменён/);
});

test('обязательность Атрибута изменена — нарушение', () => {
  const { files } = renderedBase();
  const { content } = readGeneratedChangesets(
    files.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  const source = baseSource(true);
  const { model } = buildModel(source);
  const outcome = compareDraftWithGenerated(source, model, content, new Map([['case.Role', 'role']]));
  assert.equal(outcome.status, 'violations');
  if (outcome.status !== 'violations') return;
  assert.equal(outcome.violations[0].line, 12);
  assert.match(outcome.violations[0].message, /обязательность Атрибута email/);
});

test('changeset базового комплекта не разбирается — нарушение с именем файла', () => {
  const { content, violations } = readGeneratedChangesets([
    { path: 'changelogs/objects/types/Version20261209001500_create_type_role.sql', content: '-- liquibase formatted sql\n\n-- changeset forge:create-enum-role logicalFilePath:changelogs/objects/types/Version20261209001500_create_type_role.sql\nCREATE TYPE "role" AS ENUM (\'ROLE_ADMIN\');\n-- rollback DROP TYPE "role";\n' },
    { path: 'changelogs/objects/tables/Version20261209001600_handwritten.sql', content: '-- liquibase formatted sql\n\n-- changeset forge:handwritten logicalFilePath:changelogs/objects/tables/Version20261209001600_handwritten.sql\nCREATE TABLE hand_made ();\n-- rollback\n' },
  ]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].file, 'changelogs/objects/tables/Version20261209001600_handwritten.sql');
  assert.deepEqual([...content.enums.keys()], ['role']);
});

test('дополнения базового комплекта читаются: значение и колонка', () => {
  const adapter = new LiquibaseChangelogAdapter();
  const base = buildModel(baseSource()).model;
  const baseFiles = adapter.render(base, { schema: 'public' }, VersionTimestamp.fromDigits('20261209001500'));
  const source = changedSource();
  const changed = buildModel(source).model;
  const { additions } = (() => {
    const reading = readGeneratedChangesets(
      baseFiles.filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
    );
    const outcome = compareDraftWithGenerated(source, changed, reading.content, new Map([['case.Role', 'role']]));
    assert.equal(outcome.status, 'additions');
    return outcome as { status: 'additions'; additions: { enums: readonly unknown[]; enumValues: readonly unknown[]; entities: readonly unknown[]; attributes: readonly unknown[] } };
  })();

  const deltaFiles = adapter.render(changed, { schema: 'public' }, VersionTimestamp.fromDigits('20261210000000'), additions as never);
  const sqlFiles = deltaFiles.filter((file) => file.path.endsWith('.sql')).map((file) => `${file.path}\n${file.content}`);
  const joined = sqlFiles.join('\n---\n');
  assert.match(joined, /update_type_role_add_value_role_guest\.sql/);
  assert.match(joined, /ALTER TYPE "role" ADD VALUE IF NOT EXISTS 'ROLE_GUEST' BEFORE 'ROLE_USER';/);
  assert.match(joined, /-- rollback empty/);
  assert.match(joined, /update_table_user_add_is_active\.sql/);
  assert.match(joined, /ALTER TABLE "public"\."user" ADD COLUMN "is_active" boolean;/);
  assert.match(joined, /DROP COLUMN "is_active"/);
  assert.match(joined, /create_table_order\.sql/);
  assert.match(joined, /create_primarykey_order\.sql/);
  assert.match(joined, /create_foreignkey_order_user_id\.sql/);

  // Повторное чтение дополненного комплекта: значение и колонка уже сгенерированы.
  const second = readGeneratedChangesets(
    [...baseFiles, ...deltaFiles].filter((file) => file.path.endsWith('.sql')).map((file) => ({ path: file.path, content: file.content })),
  );
  assert.deepEqual(second.violations, []);
  assert.deepEqual(second.content.enums.get('role')?.values, ['ROLE_ADMIN', 'ROLE_GUEST', 'ROLE_USER']);
  assert.deepEqual(
    second.content.tables.get('user')?.columns.map((column) => `${column.name}:${column.type}:${column.optional}`),
    ['id:uuid:false', 'email:text:false', 'role:role:false', 'is_active:boolean:true'],
  );
  assert.deepEqual([...second.content.tables.keys()].sort(), ['order', 'user']);
});
