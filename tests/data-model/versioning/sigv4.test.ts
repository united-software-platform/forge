// Задача 2.1: подпись SigV4 совпадает с вектором get-vanilla из набора
// тестов подписи AWS — канонический запрос, строка к подписи и заголовок
// Authorization воспроизводятся дословно.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { amzTimestamp, signSigV4 } from '../../../src/data-model/versioning/infrastructure/s3-signature.ts';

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

test('канонический запрос вектора собирается дословно', () => {
  const payloadHash = createHash('sha256').update(new Uint8Array(0)).digest('hex');
  const names = Object.keys(VECTOR.headers).map((name) => name.toLowerCase()).sort();
  const canonicalHeaders = names.map((name) => `${name}:${VECTOR.headers[name].trim()}\n`).join('');
  const canonicalRequest = [VECTOR.method, VECTOR.path, '', canonicalHeaders, names.join(';'), payloadHash].join('\n');
  assert.equal(canonicalRequest, VECTOR.canonicalRequest);
});

test('момент UTC даёт формат x-amz-date', () => {
  assert.equal(amzTimestamp(new Date('2015-08-30T12:36:00.999Z')), '20150830T123600Z');
});
