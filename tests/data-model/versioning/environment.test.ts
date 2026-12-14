// Задача 6.1: координаты S3 и ключи доступа — из переменных окружения:
// умолчания адреса из MINIO_PORT, бакет forge, регион us-east-1; без
// переменной ключа команда не начинается и называет её.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { readS3Environment } from '../../../src/data-model/versioning/infrastructure/s3-environment.ts';

const KEYS = { FORGE_S3_ACCESS_KEY: 'test-key', FORGE_S3_SECRET_KEY: 'test-secret' };

test('умолчания: адрес из MINIO_PORT, бакет forge, регион us-east-1', () => {
  const environment = readS3Environment({ ...KEYS, MINIO_PORT: '9000' });
  assert.equal(environment.endpoint, 'http://127.0.0.1:9000');
  assert.equal(environment.bucket, 'forge');
  assert.equal(environment.region, 'us-east-1');
  assert.equal(environment.accessKey, 'test-key');
  assert.equal(environment.secretKey, 'test-secret');
});

test('порт MinIO из окружения доходит до адреса', () => {
  const environment = readS3Environment({ ...KEYS, MINIO_PORT: '9100' });
  assert.equal(environment.endpoint, 'http://127.0.0.1:9100');
});

test('координаты заданы — перекрывают умолчания', () => {
  const environment = readS3Environment({
    ...KEYS,
    FORGE_S3_ENDPOINT: 'http://s3.example:8080',
    FORGE_S3_BUCKET: 'other',
    FORGE_S3_REGION: 'eu-central-1',
  });
  assert.equal(environment.endpoint, 'http://s3.example:8080');
  assert.equal(environment.bucket, 'other');
  assert.equal(environment.region, 'eu-central-1');
});

test('нет ключа доступа — ошибка окружения с именем переменной', () => {
  assert.throws(() => readS3Environment({ FORGE_S3_SECRET_KEY: 's' }), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /FORGE_S3_ACCESS_KEY не задана/);
    assert.match(error.message, /выдаёт администратор/);
    return true;
  });
});

test('нет секретного ключа — ошибка окружения с именем переменной', () => {
  assert.throws(() => readS3Environment({ FORGE_S3_ACCESS_KEY: 'k' }), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /FORGE_S3_SECRET_KEY не задана/);
    return true;
  });
});

test('пустое значение переменной — как не заданная', () => {
  assert.throws(() => readS3Environment({ ...KEYS, FORGE_S3_ACCESS_KEY: '' }), /FORGE_S3_ACCESS_KEY/);
});
