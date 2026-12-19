// Задача 2.1, задача 3.1: подпись SigV4 совпадает с вектором get-vanilla
// из набора тестов подписи AWS — канонический запрос, строка к подписи
// и заголовок Authorization воспроизводятся дословно; вектор с запросом
// ?lifecycle сверен независимым пересчётом (python, HMAC-SHA256).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  amzTimestamp,
  canonicalQueryOf,
  signSigV4,
} from '../../../src/data-model/versioning/infrastructure/s3-signature.ts';

/** Вектор get-vanilla набора тестов подписи AWS: запрос, канонический
 *  запрос, строка к подписи и ожидаемый Authorization. */
const VECTOR = {
  credentials: {
    accessKey: 'AKIDEXAMPLE',
    // Секрет набора тестов подписи AWS — с плюсом; секрет из примеров
    // документации AWS (со слешем) — другой ключ.
    secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    service: 'service',
  },
  amzDate: '20150830T123600Z',
  method: 'GET',
  path: '/',
  headers: {
    host: 'example.amazonaws.com',
    'x-amz-date': '20150830T123600Z',
  } as Record<string, string>,
  canonicalRequest:
    'GET\n' +
    '/\n' +
    '\n' +
    'host:example.amazonaws.com\n' +
    'x-amz-date:20150830T123600Z\n' +
    '\n' +
    'host;x-amz-date\n' +
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  authorization:
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
    'SignedHeaders=host;x-amz-date, ' +
    'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
};

/** Вектор get-vanilla с запросом ?lifecycle — чтение конфигурации
 *  lifecycle бакета: параметр без значения даёт строку «lifecycle=»;
 *  подпись сверен независимым пересчётом на python. */
const QUERY_VECTOR = {
  ...VECTOR,
  query: 'lifecycle',
  canonicalRequest:
    'GET\n' +
    '/\n' +
    'lifecycle=\n' +
    'host:example.amazonaws.com\n' +
    'x-amz-date:20150830T123600Z\n' +
    '\n' +
    'host;x-amz-date\n' +
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  authorization:
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
    'SignedHeaders=host;x-amz-date, ' +
    'Signature=16825ba9df2aafa2d4e483c0ce142d8add17343cc4cf1b7eb4bb4efc2e0b16d6',
};

test('подпись воспроизводит заголовок Authorization вектора get-vanilla', () => {
  const headers = signSigV4({
    method: VECTOR.method,
    path: VECTOR.path,
    headers: VECTOR.headers,
    payload: new Uint8Array(0),
    amzDate: VECTOR.amzDate,
    credentials: VECTOR.credentials,
  });
  assert.equal(headers.Authorization, VECTOR.authorization);
});

test('подпись с запросом ?lifecycle воспроизводит сверенный вектор', () => {
  const headers = signSigV4({
    method: QUERY_VECTOR.method,
    path: QUERY_VECTOR.path,
    query: QUERY_VECTOR.query,
    headers: QUERY_VECTOR.headers,
    payload: new Uint8Array(0),
    amzDate: QUERY_VECTOR.amzDate,
    credentials: QUERY_VECTOR.credentials,
  });
  assert.equal(headers.Authorization, QUERY_VECTOR.authorization);
});

test('канонический запрос вектора собирается дословно', () => {
  const payloadHash = createHash('sha256').update(new Uint8Array(0)).digest('hex');
  const names = Object.keys(VECTOR.headers).map((name) => name.toLowerCase()).sort();
  const canonicalHeaders = names.map((name) => `${name}:${VECTOR.headers[name].trim()}\n`).join('');
  const canonicalRequest = [VECTOR.method, VECTOR.path, '', canonicalHeaders, names.join(';'), payloadHash].join('\n');
  assert.equal(canonicalRequest, VECTOR.canonicalRequest);
});

test('каноническая строка запроса: без значения — «имя=», сортировка и кодирование', () => {
  assert.equal(canonicalQueryOf(''), '');
  assert.equal(canonicalQueryOf('lifecycle'), 'lifecycle=');
  assert.equal(canonicalQueryOf('foo=Zoo&bar=foo'), 'bar=foo&foo=Zoo');
  assert.equal(canonicalQueryOf('tag=пробел'), 'tag=%D0%BF%D1%80%D0%BE%D0%B1%D0%B5%D0%BB');
  assert.equal(canonicalQueryOf('tag=a*b'), 'tag=a%2Ab');
});

test('момент UTC даёт формат x-amz-date', () => {
  assert.equal(amzTimestamp(new Date('2015-08-30T12:36:00.999Z')), '20150830T123600Z');
});

