// Подпись запросов SigV4 на встроенном node:crypto — без пакетов: клиент
// хранилища и мост Рабочего процесса подписывают запросы одинаково.
// Канонический запрос собирается из метода, пути, отсортированных
// заголовков и суммы тела; подпись — цепочка HMAC-SHA256 от ключей доступа.

import { createHash, createHmac } from 'node:crypto';

/** Ключи доступа и координаты подписи: регион и сервис. */
export interface SigV4Credentials {
  readonly accessKey: string;
  readonly secretKey: string;
  readonly region: string;
  readonly service: string;
}

/** Момент UTC в формате x-amz-date: 20150830T123600Z. */
export function amzTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Подпись SigV4: канонический запрос из метода, пути и заголовков — уже
 *  с host и x-amz-date; строка запроса не участвует — операции клиента её
 *  не несут. Возвращает те же заголовки с добавленным Authorization. */
export function signSigV4(input: {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly payload: Uint8Array;
  readonly amzDate: string;
  readonly credentials: SigV4Credentials;
}): Record<string, string> {
  const payloadHash = createHash('sha256').update(input.payload).digest('hex');
  const names = Object.keys(input.headers)
    .map((name) => name.toLowerCase())
    .sort();
  const canonicalHeaders = names.map((name) => `${name}:${input.headers[name].trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [input.method, input.path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');

  const date = input.amzDate.slice(0, 8);
  const scope = `${date}/${input.credentials.region}/${input.credentials.service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    input.amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');

  let key = createHmac('sha256', `AWS4${input.credentials.secretKey}`).update(date).digest();
  key = createHmac('sha256', key).update(input.credentials.region).digest();
  key = createHmac('sha256', key).update(input.credentials.service).digest();
  key = createHmac('sha256', key).update('aws4_request').digest();
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');

  return {
    ...input.headers,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKey}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** Подпись запроса S3: заголовки host, x-amz-content-sha256 и x-amz-date —
 *  как требует хранилище. Путь — с бакетом: /<бакет>/<ключ>. */
export function signS3Request(input: {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly payload: Uint8Array;
  readonly amzDate: string;
  readonly credentials: SigV4Credentials;
}): Record<string, string> {
  return signSigV4({
    method: input.method,
    path: input.path,
    headers: {
      host: input.host,
      'x-amz-content-sha256': createHash('sha256').update(input.payload).digest('hex'),
      'x-amz-date': input.amzDate,
    },
    payload: input.payload,
    amzDate: input.amzDate,
    credentials: { ...input.credentials, service: 's3' },
  });
}
