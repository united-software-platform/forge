// Задачи 1.1 и 1.2: объекты-значения координат Проверочной базы данных —
// умолчания, суффиксы, отказы для значений вне правила; правило исхода
// отказа Liquibase — оба маркера, отказ без маркеров, успех, маркер при
// коде 0 не считается отказом.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VerificationDatabaseName,
  VerificationIndexPrefix,
} from '../../../src/data-model/apply/domain/verification-database.ts';
import {
  migrationFailureKind,
  tailOutput,
} from '../../../src/data-model/apply/domain/migration-failure.ts';

test('имя базы: умолчание forge_verification, суффиксы допустимы', () => {
  assert.equal(VerificationDatabaseName.default().value, 'forge_verification');
  assert.equal(VerificationDatabaseName.from('forge_verification').value, 'forge_verification');
  assert.equal(VerificationDatabaseName.from('forge_verification_kwork').value, 'forge_verification_kwork');
  assert.equal(
    VerificationDatabaseName.from('forge_verification_apply_check').value,
    'forge_verification_apply_check',
  );
});

test('имя базы: отказы вне правила с текстом правила', () => {
  const cases = [
    'orders',
    'forge_verification_',
    'forge_Verification',
    'forge_verification-Kwork',
    `forge_verification_${'a'.repeat(63 - 'forge_verification_'.length + 1)}`,
  ];
  for (const raw of cases) {
    assert.throws(
      () => VerificationDatabaseName.from(raw),
      /имя базы данных — forge_verification или forge_verification_<суффикс>/,
      `ожидался отказ для ${raw}`,
    );
  }
  // Ровно 63 знака — допустимо.
  assert.equal(VerificationDatabaseName.from(`forge_verification_${'a'.repeat(44)}`).value.length, 63);
});

test('префикс индексов: умолчание forge_verification_, суффиксы и дефисы допустимы', () => {
  assert.equal(VerificationIndexPrefix.default().value, 'forge_verification_');
  assert.equal(VerificationIndexPrefix.from('forge_verification_').value, 'forge_verification_');
  assert.equal(VerificationIndexPrefix.from('forge_verification_kwork_').value, 'forge_verification_kwork_');
  assert.equal(VerificationIndexPrefix.from('forge_verification_k-work_').value, 'forge_verification_k-work_');
});

test('префикс индексов: отказы вне правила с текстом правила', () => {
  const cases = ['orders_', 'forge_verification', 'Forge_Verification_', 'forge_verification__kwork'];
  for (const raw of cases) {
    assert.throws(
      () => VerificationIndexPrefix.from(raw),
      /префикс индексов — forge_verification_ или forge_verification_<суффикс>_/,
      `ожидался отказ для ${raw}`,
    );
  }
});

test('правило отказа Liquibase: маркеры неприменимости и среда', () => {
  assert.equal(migrationFailureKind({ code: 0, output: 'Validation Failed' }), 'none');
  assert.equal(migrationFailureKind({ code: 1, output: '…Validation Failed…' }), 'not-applicable');
  assert.equal(
    migrationFailureKind({ code: 1, output: '…Migration failed for change set foo.yml::1…' }),
    'not-applicable',
  );
  assert.equal(migrationFailureKind({ code: 1, output: 'Connection refused: jdbc:postgresql://…' }), 'environment');
  assert.equal(migrationFailureKind({ code: 255, output: 'Unexpected error' }), 'environment');
  assert.equal(migrationFailureKind({ code: 0, output: '' }), 'none');
});

test('хвост вывода: короткий целиком, длинный обрезается с многоточием', () => {
  assert.equal(tailOutput('  short  ', 10), 'short');
  const long = 'x'.repeat(3000);
  const tailed = tailOutput(long, 2000);
  assert.equal(tailed.length, 2001);
  assert.ok(tailed.startsWith('…'));
});
