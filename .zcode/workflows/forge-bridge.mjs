// Мост Рабочего процесса изменения модели — MCP-клиент из командной строки
// без пакетов: только встроенные модули node и fetch. Говорит с сервером
// Инструментов forge по Streamable HTTP, токен — переменная окружения
// FORGE_MCP_HTTP_TOKEN. Лежит рядом со сценарием процесса и переносится
// вместе с ним: ни код forge, ни его пакеты мосту не нужны.
//
// Подкоманды:
// - call <инструмент> <аргументы JSON> — вызов Инструмента: печатает stdout
//   и stderr Инструмента и завершается его кодом; инструмент чтения печатает
//   результат JSON и завершается нулём;
// - deliver <аргументы JSON> — доставка Модели данных и комплекта Данных
//   наката из S3 по ссылке — {reference, destination}: читает манифест
//   проекта в корне адреса models/<проект>/, сверяет его сумму со ссылкой,
//   скачивает перечисленные файлы по путям манифеста от корня бакета — модуль
//   модели со всеми пакетами проекта, дерево Liquibase, индексы и файлы
//   упаковки — и записывает их в каталог назначения — model/ и kit/ — по
//   правилу раскладки; манифест комплекта kit/manifest.json собирает из
//   записей манифеста проекта и описания упаковки; ссылка прежних раскладок
//   и иная раскладка отвергаются до записи; каждый файл на диске сверяется
//   по SHA-256 с манифестом проекта; к серверу MCP доставка не обращается —
//   ключи доступа к S3 берутся из окружения;
// - inspect <назначение> — годится ли каталог назначения для доставки, без
//   обращения к серверу: не корень модуля buf, model/ и kit/ — каталоги.
// Коды возврата: 0 — выполнено; 1–2 — код вызванного Инструмента; 3 — вызов
// не выполнен (токен, сервер, аргументы, S3 недоступен, отказ в доступе,
// ключи S3 не заданы); 4 — набор не доставлен: ссылка прежней раскладки,
// Версия модели не опубликована, сумма манифеста разошлась со ссылкой, иная
// раскладка, путь вне правила раскладки, неполный комплект, назначение не
// подходит, посторонние файлы в назначении, расхождение сумм.

import { createHash, createHmac } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, rmdir, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const USAGE =
  'вызов: forge-bridge.mjs call <инструмент> <аргументы JSON> [--http <адрес:порт>] | ' +
  'forge-bridge.mjs deliver <аргументы JSON> | ' +
  'forge-bridge.mjs inspect <назначение>';
// Адрес сервера по умолчанию — тот же, что у сетевого транспорта сервера.
const DEFAULT_ADDRESS = '127.0.0.1:8765';
// Переменная токена — та же, что у сетевого транспорта сервера.
const TOKEN_VARIABLE = 'FORGE_MCP_HTTP_TOKEN';
// Версия протокола, которую мост предлагает при знакомстве; сервер отвечает своей.
const PROTOCOL_VERSION = '2025-06-18';
// Сервер ждёт команду с Liquibase до 600 с; запас — на обмен по HTTP.
const WAIT_MS = 660_000;
// Один запрос к S3 — свой предел ожидания.
const S3_WAIT_MS = 30_000;
const READ_TOOLS = new Set(['read_draft', 'read_apply_data']);
// Координаты и ключи доступа к S3 — переменными окружения; умолчания адреса
// и бакета — те же, что у операции «Версионирование»: порт MinIO из
// окружения, бакет forge.
const S3_ENDPOINT_VARIABLE = 'FORGE_S3_ENDPOINT';
const S3_BUCKET_VARIABLE = 'FORGE_S3_BUCKET';
const S3_REGION_VARIABLE = 'FORGE_S3_REGION';
const S3_ACCESS_KEY_VARIABLE = 'FORGE_S3_ACCESS_KEY';
const S3_SECRET_KEY_VARIABLE = 'FORGE_S3_SECRET_KEY';
const S3_DEFAULT_ENDPOINT = `http://127.0.0.1:${process.env.MINIO_PORT ?? '9000'}`;
const S3_DEFAULT_BUCKET = 'forge';
const S3_DEFAULT_REGION = 'us-east-1';

// Раскладка доставки в каталоге назначения и запись прежней доставки.
const MODEL_DIR = 'model';
const KIT_DIR = 'kit';
const RECORD_NAME = '.forge-delivery.json';
const MODEL_ROOT_FILES = ['buf.yaml'];
// Обязательные файлы комплекта; манифест комплекта мост собирает сам.
const KIT_REQUIRED_FILES = ['apply.sh', 'README.md', 'changelogs/root-changelog.xml'];
const KIT_MANIFEST = `${KIT_DIR}/manifest.json`;
// Раскладка манифеста, которую понимает мост: манифест — один, в корне адреса
// проекта; записи — пути от корня бакета. Прежние раскладки не читаются.
const LAYOUT = 5;
// Версия прото — сегмент пути файла модели и индексов.
const PROTO_VERSION = 'v1';
// Область упаковки — вне адреса модели: kit/<сумма описания>/<файл>; описание
// перечисляет файлы упаковки и называет команды наката комплекта.
const PACKAGING_DIR = 'kit';
const PACKAGING_DESCRIPTION = 'kit.json';
// Имя проекта и модели — один сегмент; сумма — 64 знака.
const NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DELIVERY_ARGS = 'аргументы доставки — JSON-объект с reference ({project, version, sha256}) и destination';
const UPDATE_WORKFLOW = 'обновите Рабочий процесс скриптом установки из README forge';

/** Ошибка окружения на стороне моста — каталог назначения не записался — код 2. */
class EnvironmentFailure extends Error {}

/** Набор не доставлен: ссылка не принята, комплект или назначение — код 4. */
class Rejected extends Error {}

// Разбор аргументов после подкоманды: позиционные — по счёту, адрес — флагом --http.
function parseTail(rest, wanted) {
  const positional = [];
  let address = DEFAULT_ADDRESS;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--http' && rest[i + 1] !== undefined) {
      address = rest[i + 1];
      i += 1;
    } else if (positional.length < wanted) {
      positional.push(arg);
    } else {
      throw new Error(`лишний аргумент: ${arg}\n${USAGE}`);
    }
  }
  if (positional.length < wanted) {
    throw new Error(USAGE);
  }
  return { positional, address };
}

/** Токен — из окружения; без него вызов по HTTP не выполняется. */
function readToken() {
  const value = process.env[TOKEN_VARIABLE];
  if (value === undefined || value.trim() === '') {
    throw new Error(`переменная окружения ${TOKEN_VARIABLE} не задана: вызов по HTTP без токена не выполняется`);
  }
  return value.trim();
}

// Причина сбоя транспорта — по ошибке fetch, разбора ответа или статусу HTTP.
function transportFailure(error) {
  if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    return `сервер не ответил за ${WAIT_MS / 1000} с`;
  }
  const code = error.cause?.code;
  if (code === 'ECONNREFUSED') {
    return 'соединение отклонено — по этому адресу никто не слушает; поднимите демон сервера Инструментов (в forge: mise daemons start tools-serve)';
  }
  if (error instanceof SyntaxError) {
    return `ответ не JSON: ${error.message}`;
  }
  if (error.cause === undefined) {
    return error.message;
  }
  return `${error.message}: ${code === undefined ? error.cause.message : code}`;
}

function httpFailure(status, text, address) {
  if (status === 401) {
    return `сервер отклонил токен (HTTP 401): значение ${TOKEN_VARIABLE} не совпадает с токеном сервера`;
  }
  const detail = text.trim().slice(0, 500);
  return `сервер ответил HTTP ${status}${detail === '' ? '' : `: ${detail}`}`;
}

// Один запрос JSON-RPC: ответ — объект JSON-RPC, уведомление — без ответа.
async function request(address, headers, message) {
  try {
    const response = await fetch(`http://${address}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      return { status: response.status, text };
    }
    return text === '' ? {} : JSON.parse(text);
  } catch (error) {
    throw new Error(`обращение к серверу Инструментов по адресу ${address}: ${transportFailure(error)}`);
  }
}

// Ответ сервера — исход моста: код Инструмента, JSON чтения или код 3.
function outcomeOf(name, message) {
  if (message.error !== undefined) {
    return { code: 3, stdout: '', stderr: `сервер вернул ошибку MCP: ${message.error.message}\n` };
  }
  const result = message.result ?? {};
  const texts = (result.content ?? [])
    .filter((part) => part.type === 'text' && part.text !== undefined)
    .map((part) => part.text);
  if (result.isError === true) {
    return { code: 3, stdout: '', stderr: `${texts.join('\n')}\n` };
  }
  let payload = result.structuredContent;
  if (payload === undefined) {
    try {
      payload = JSON.parse(texts.join(''));
    } catch {
      return { code: 3, stdout: '', stderr: 'ответ сервера не повторяет контракт команды\n' };
    }
  }
  if (READ_TOOLS.has(name)) {
    return { code: 0, stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr: '' };
  }
  if (typeof payload?.exitCode !== 'number' || typeof payload.stdout !== 'string' || typeof payload.stderr !== 'string') {
    return { code: 3, stdout: '', stderr: 'ответ сервера не повторяет контракт команды\n' };
  }
  return { code: payload.exitCode, stdout: payload.stdout, stderr: payload.stderr };
}

// Сеанс с сервером: знакомство один раз, вызовы — по инструменту.
async function openSession(address, token) {
  const base = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  };
  const hello = await request(
    address,
    base,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'forge-workflow-bridge', version: '1.0.0' },
      },
    },
  );
  if (hello.status !== undefined || typeof hello.result?.protocolVersion !== 'string') {
    throw new Error(
      hello.status === undefined
        ? `сервер по адресу ${address} не ответил на знакомство MCP`
        : httpFailure(hello.status, hello.text, address),
    );
  }
  const headers = { ...base, 'mcp-protocol-version': hello.result.protocolVersion };
  const ready = await request(address, headers, { jsonrpc: '2.0', method: 'notifications/initialized' });
  if (ready.status !== undefined) {
    throw new Error(httpFailure(ready.status, ready.text, address));
  }
  return {
    async invoke(name, args) {
      const reply = await request(address, headers, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      if (reply.status !== undefined) {
        throw new Error(httpFailure(reply.status, reply.text, address));
      }
      return outcomeOf(name, reply);
    },
  };
}

// Подкоманда call: один вызов Инструмента, вывод — на свои потоки.
async function runCall(rest) {
  const { positional: [name, argsJson], address } = parseTail(rest, 2);
  // Аргументы разбираются до обращения к серверу: отказ вызова не зависит от сети.
  const args = parseJson(argsJson) ?? {};
  const session = await openSession(address, readToken());
  const outcome = await session.invoke(name, args);
  process.stdout.write(outcome.stdout);
  process.stderr.write(outcome.stderr);
  process.exitCode = outcome.code & 0xff;
}

// --- Чтение S3 по ссылке ------------------------------------------------------

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Момент UTC в формате x-amz-date: 20150830T123600Z. */
export function amzTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Подпись SigV4: канонический запрос из метода, пути и заголовков; строка
 *  запроса не участвует — чтение S3 её не несёт. Вторая копия подписи
 *  операции «Версионирование»: мост не импортирует код forge, обе копии
 *  проверяются одним вектором из набора AWS. */
export function signSigV4(input) {
  const payloadHash = createHash('sha256').update(input.payload).digest('hex');
  const names = Object.keys(input.headers)
    .map((name) => name.toLowerCase())
    .sort();
  const canonicalHeaders = names.map((name) => `${name}:${input.headers[name].trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [input.method, input.path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const date = input.amzDate.slice(0, 8);
  const scope = `${date}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    input.amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');
  let key = createHmac('sha256', `AWS4${input.secretKey}`).update(date).digest();
  key = createHmac('sha256', key).update(input.region).digest();
  key = createHmac('sha256', key).update(input.service).digest();
  key = createHmac('sha256', key).update('aws4_request').digest();
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');
  return {
    ...input.headers,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** Подпись запроса S3: заголовки host, x-amz-content-sha256 и x-amz-date —
 *  как требует хранилище. Путь — с бакетом: /<бакет>/<ключ>. */
function signS3Request(input) {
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
    accessKey: input.accessKey,
    secretKey: input.secretKey,
    region: input.region,
    service: 's3',
  });
}

/** Координаты и ключи доступа к S3 из окружения; без ключей доставка
 *  не выполняется — доступ проекту-потребителю выдаёт администратор. */
function readS3Environment() {
  const accessKey = process.env[S3_ACCESS_KEY_VARIABLE];
  const secretKey = process.env[S3_SECRET_KEY_VARIABLE];
  if (accessKey === undefined || accessKey.trim() === '') {
    throw new Error(`переменная окружения ${S3_ACCESS_KEY_VARIABLE} не задана: доступ к S3 выдаёт администратор`);
  }
  if (secretKey === undefined || secretKey.trim() === '') {
    throw new Error(`переменная окружения ${S3_SECRET_KEY_VARIABLE} не задана: доступ к S3 выдаёт администратор`);
  }
  return {
    endpoint: process.env[S3_ENDPOINT_VARIABLE]?.trim() || S3_DEFAULT_ENDPOINT,
    bucket: process.env[S3_BUCKET_VARIABLE]?.trim() || S3_DEFAULT_BUCKET,
    region: process.env[S3_REGION_VARIABLE]?.trim() || S3_DEFAULT_REGION,
    accessKey: accessKey.trim(),
    secretKey: secretKey.trim(),
  };
}

/** Объект из S3 по ключу; отсутствие — null, не ошибка. Отказ в доступе и
 *  недоступный адрес — ошибка с причиной; ключи — в сообщении об отказе.
 *  Соединения не держатся: Keep-Alive закрывается, чтобы макеты S3 в
 *  тестах завершались без ожидания. */
async function s3GetObject(s3, key) {
  const url = new URL(s3.endpoint);
  const host = url.port === '' ? url.hostname : `${url.hostname}:${url.port}`;
  let response;
  try {
    response = await fetch(`${s3.endpoint}/${s3.bucket}/${key}`, {
      method: 'GET',
      headers: {
        ...signS3Request({
          method: 'GET',
          host,
          path: `/${s3.bucket}/${key}`,
          payload: Buffer.alloc(0),
          amzDate: amzTimestamp(new Date()),
          accessKey: s3.accessKey,
          secretKey: s3.secretKey,
          region: s3.region,
        }),
        connection: 'close',
      },
      signal: AbortSignal.timeout(S3_WAIT_MS),
    });
  } catch (error) {
    const cause = error.name === 'TimeoutError' || error.name === 'AbortError' ? `не ответил за ${S3_WAIT_MS / 1000} с` : error.cause?.code ?? error.message;
    throw new Error(`S3 недоступен: ${s3.endpoint} (${cause})`);
  }
  if (response.status === 404) {
    return null;
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(`S3 отказал в доступе при чтении ${key}: проверьте ключи ${S3_ACCESS_KEY_VARIABLE} и ${S3_SECRET_KEY_VARIABLE} — доступ выдаёт администратор`);
  }
  if (!response.ok) {
    const text = (await response.text()).trim().slice(0, 300);
    throw new Error(`S3 ответил ${response.status} при чтении ${key}${text === '' ? '' : `: ${text}`}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

// --- Доставка ----------------------------------------------------------------

/** Безопасный относительный путь файла: сегменты без «..», «.» и пустых, не абсолютный. */
function safeRelative(path) {
  return (
    typeof path === 'string' &&
    path !== '' &&
    !isAbsolute(path) &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    path.split('/').every((segment) => segment !== '..' && segment !== '.' && segment !== '')
  );
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`аргументы не разобраны как JSON: ${error.message}`);
  }
}

/** Отказ с перечнем проблем — набор не доставлен. */
function reject(problems) {
  if (problems.length > 0) {
    throw new Rejected(`набор не принят:\n  - ${problems.join('\n  - ')}`);
  }
}

/** Каталоги, в которые попадает файл набора: все предки пути файла. */
function ancestorDirs(path) {
  const segments = path.split('/');
  const dirs = [];
  for (let depth = 1; depth < segments.length; depth += 1) {
    dirs.push(segments.slice(0, depth).join('/'));
  }
  return dirs;
}

/** Правило раскладки — путь файла комплекта из пути манифеста от корня
 *  бакета. Вторая копия правила домена «Версионирования» (kitPathOf): мост
 *  не импортирует код forge, обе копии сверяются тестом соответствия на
 *  манифестах кейсов. Корень адреса — проект: модуль модели со всеми
 *  пакетами — в model/, дерево Liquibase — в kit/changelogs/, дополнения
 *  mapping — в kit/opensearch-mapping/, индексы — в kit/opensearch/, файлы
 *  упаковки kit/<сумма>/<файл> — в kit/. Путь вне правила — ошибка. */
export function kitPathOf(project, key) {
  const root = `models/${project}`;
  const prefixes = [
    [`${root}/model/`, `${MODEL_DIR}/`],
    [`${root}/apply-data/liquibase/changelogs/`, `${KIT_DIR}/changelogs/`],
    [`${root}/apply-data/opensearch/${PROTO_VERSION}/mapping/`, `${KIT_DIR}/opensearch-mapping/`],
    [`${root}/apply-data/opensearch/${PROTO_VERSION}/`, `${KIT_DIR}/opensearch/`],
  ];
  const rule = prefixes.find(([prefix]) => key.startsWith(prefix));
  if (rule !== undefined) {
    return rule[1] + key.slice(rule[0].length);
  }
  const rest = key.startsWith(`${PACKAGING_DIR}/`) ? key.slice(`${PACKAGING_DIR}/`.length) : '';
  const slash = rest.indexOf('/');
  if (slash > 0) {
    return `${KIT_DIR}/${rest.slice(slash + 1)}`;
  }
  throw new Error(`путь манифеста не входит в правило раскладки: «${key}»`);
}

/** Ссылка на Версию модели проекта из аргументов доставки: проект, версия
 *  прото — строка — и сумма манифеста проекта; Версия модели одна на
 *  проект, модель ссылка не называет. Прав доступа ссылка не несёт.
 *  Ссылка прежних раскладок — с именем модели, Версией модели номером или
 *  без проекта — отвергается до чтения S3. */
function referenceOf(input) {
  const reference = input?.reference;
  const isName = (value) => typeof value === 'string' && NAME.test(value);
  const hasSum = typeof reference?.sha256 === 'string' && SHA256.test(reference.sha256);
  const former =
    reference?.model !== undefined
      ? 'называет модель'
      : Number.isInteger(reference?.version)
        ? `называет Версию модели номером ${reference.version}`
        : reference?.project === undefined
          ? 'не называет проект'
          : undefined;
  if (hasSum && former !== undefined && (reference?.project === undefined || isName(reference.project))) {
    throw new Rejected(
      `ссылка — прежней раскладки: ${former}; ссылка раскладки 5 называет проект и версию прото строкой — ${UPDATE_WORKFLOW}`,
    );
  }
  if (!isName(reference?.project) || typeof reference?.version !== 'string' || reference.version === '' || !hasSum) {
    throw new Error(`${DELIVERY_ARGS}\n${USAGE}`);
  }
  return reference;
}

/** Манифест модели: файлы модуля, Данных наката и упаковки с суммами;
 *  приёмка — безопасный путь без повторов, объявленные сумма и размер равны
 *  скачанному. Возвращает принятые файлы — путь от корня бакета. */
function acceptManifest(manifest, downloaded) {
  const problems = [];
  if (!Array.isArray(manifest?.files) || manifest.files.length === 0) {
    throw new Rejected('манифест проекта не перечисляет файлов');
  }
  const accepted = [];
  const paths = new Set();
  for (const entry of manifest.files) {
    if (!safeRelative(entry?.path)) {
      problems.push(`манифест проекта: путь вне каталога: ${String(entry?.path)}`);
      continue;
    }
    if (paths.has(entry.path)) {
      problems.push(`манифест проекта: путь повторяется: ${entry.path}`);
      continue;
    }
    const bytes = downloaded.get(entry.path);
    if (bytes === undefined) {
      problems.push(`файла Версии модели нет в S3: ${entry.path}`);
      continue;
    }
    if (sha256Hex(bytes) !== entry.sha256 || bytes.length !== entry.size) {
      problems.push(`файл Версии модели не сходится с манифестом: ${entry.path}`);
      continue;
    }
    paths.add(entry.path);
    accepted.push({ path: entry.path, bytes, sha256: entry.sha256, size: bytes.length });
  }
  reject(problems);
  return accepted;
}

/** Полнота комплекта: модуль модели — buf.yaml и хотя бы один proto-файл
 *  в пространстве имён проекта — model/proto/<проект>/<модель>/v1/
 *  <модель>.proto; комплект — корневой changelog, Index JSON, драйвер,
 *  инструкция и сценарий наката в kit/; путь одного файла — не каталог
 *  другого. */
function completenessProblems(kitPaths, project) {
  const paths = new Set(kitPaths);
  const problems = [];
  for (const required of MODEL_ROOT_FILES) {
    if (!paths.has(`${MODEL_DIR}/${required}`)) {
      problems.push(`модель: нет ${required}`);
    }
  }
  const protoPrefix = `${MODEL_DIR}/proto/${project.replace(/-/g, '_')}/`;
  if (![...paths].some((path) => path.startsWith(protoPrefix) && path.endsWith('.proto'))) {
    problems.push(`модель: нет proto-файла в пространстве имён проекта ${protoPrefix}`);
  }
  for (const required of KIT_REQUIRED_FILES) {
    if (!paths.has(`${KIT_DIR}/${required}`)) {
      problems.push(`комплект: нет ${required}`);
    }
  }
  if (![...paths].some((path) => path.startsWith(`${KIT_DIR}/opensearch/`) && path.endsWith('.json') && !path.slice(`${KIT_DIR}/opensearch/`.length).includes('/'))) {
    problems.push('комплект: нет Index JSON в opensearch/');
  }
  if (![...paths].some((path) => path.startsWith(`${KIT_DIR}/liquibase_libs/`))) {
    problems.push('комплект: нет пакетов драйвера в liquibase_libs/');
  }
  for (const path of paths) {
    for (const dir of ancestorDirs(path)) {
      if (paths.has(dir)) {
        problems.push(`файл комплекта — каталог другого файла: ${dir}`);
      }
    }
  }
  return problems;
}

/** Упаковка по записям манифеста: записи kit/<сумма>/<файл> называют одну
 *  сумму описания kit.json; описание перечисляет файлы упаковки, каждый
 *  назван в манифесте с той же суммой и размером, а манифест не называет
 *  лишнего. Возвращает проблемы и описание — команды наката и параметры
 *  потребителя для манифеста комплекта. */
async function readPackaging(s3, packagingFiles) {
  if (packagingFiles.length === 0) {
    return { problems: ['комплект: манифест не перечисляет упаковку kit/<сумма>/<файл>'], description: undefined };
  }
  const sum = packagingFiles[0].path.split('/')[1];
  const root = `${PACKAGING_DIR}/${sum}/`;
  if (!SHA256.test(sum) || packagingFiles.some((file) => !file.path.startsWith(root))) {
    return { problems: ['комплект: упаковка названа не одной суммой описания kit/<сумма>/<файл>'], description: undefined };
  }
  const descriptionKey = `${root}${PACKAGING_DESCRIPTION}`;
  const bytes = await s3GetObject(s3, descriptionKey);
  if (bytes === null) {
    return { problems: [`комплект: нет описания упаковки ${descriptionKey}`], description: undefined };
  }
  let description;
  try {
    description = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    return { problems: [`комплект: описание упаковки не разбирается: ${error.message}`], description: undefined };
  }
  const problems = [];
  if (!Array.isArray(description?.files) || description.files.length === 0) {
    problems.push(`комплект: описание упаковки не перечисляет файлы: ${descriptionKey}`);
  } else {
    // Перечень файлов упаковки: описание и манифест называют одно и то же.
    const byPath = new Map(packagingFiles.map((file) => [file.path.slice(root.length), file]));
    for (const entry of description.files) {
      const file = byPath.get(entry?.path);
      if (file === undefined) {
        problems.push(`комплект: файла упаковки нет в манифесте: ${String(entry?.path)}`);
      } else if (file.sha256 !== entry.sha256 || file.size !== entry.size) {
        problems.push(`комплект: файл упаковки разошёлся с описанием kit.json: ${entry.path}`);
      }
    }
    for (const path of byPath.keys()) {
      if (!description.files.some((entry) => entry?.path === path)) {
        problems.push(`комплект: файл упаковки не назван в описании kit.json: ${path}`);
      }
    }
  }
  if (!Array.isArray(description?.applyCommands) || !Array.isArray(description?.consumerParameters)) {
    problems.push('комплект: описание упаковки не называет команды наката и параметры потребителя');
    return { problems, description: undefined };
  }
  return { problems, description };
}

/** Манифест комплекта собирает мост: файлы комплекта — путь по правилу
 *  раскладки, сумма и размер из манифеста проекта; команды наката и параметры
 *  потребителя — из описания упаковки; происхождение — адрес проекта и сумма
 *  манифеста из ссылки. Себя не перечисляет, идёт последним. */
function assembleKitManifest(kitFiles, description, reference) {
  const manifest = {
    origin: `models/${reference.project}@${reference.sha256}`,
    files: kitFiles.map(({ path, sha256, size }) => ({ path: path.slice(`${KIT_DIR}/`.length), sha256, size })),
    applyCommands: description.applyCommands,
    consumerParameters: description.consumerParameters,
  };
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { path: KIT_MANIFEST, bytes, sha256: sha256Hex(bytes), size: bytes.length };
}

/** Файлы дерева рекурсивно — пути относительно корня; ссылки не раскрываются. */
async function listEntries(root, prefix = '') {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  const found = [];
  for (const entry of entries) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...(await listEntries(join(root, entry.name), path)));
    } else {
      found.push(path);
    }
  }
  return found;
}

/** Запись прежней доставки: перечень записанных файлов; нет или не разбирается — undefined. */
async function readRecord(destRoot) {
  let text;
  try {
    text = await readFile(join(destRoot, RECORD_NAME), 'utf8');
  } catch {
    return undefined;
  }
  try {
    const record = JSON.parse(text);
    const recorded = (file) =>
      typeof file?.path === 'string' && (file.path.startsWith(`${MODEL_DIR}/`) || file.path.startsWith(`${KIT_DIR}/`));
    if (record?.version !== 1 || !Array.isArray(record.files) || !record.files.every(recorded)) {
      return undefined;
    }
    return record;
  } catch {
    return undefined;
  }
}

function environmentFailure(action, path, error) {
  return new EnvironmentFailure(`не удалось ${action} ${path}: ${error.message}`);
}

/** Состояние пути без перехода по ссылке; пути нет — undefined. */
async function stateOf(path) {
  return lstat(path).catch((error) => {
    if (error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
}

/** Назначение — относительный путь без «..»: пустые сегменты и «.» убираются. */
function destinationOf(value) {
  if (typeof value !== 'string') {
    throw new Error(`каталог назначения — строка\n${USAGE}`);
  }
  const destination = value.trim().split('/').filter((segment) => segment !== '' && segment !== '.').join('/');
  if (!safeRelative(destination)) {
    throw new Error(
      `каталог назначения — относительный путь без «..» внутри рабочего каталога, получено: ${value}`,
    );
  }
  return destination;
}

/** Назначение — корень модуля buf: в нём лежит buf.yaml, и вложенный модуль
 *  model/ попал бы в его сборку. */
async function destinationProblems(destRoot, destination) {
  if ((await stateOf(destRoot))?.isDirectory() === false) {
    return [`назначение ${destination} — не каталог`];
  }
  if ((await stateOf(join(destRoot, 'buf.yaml'))) !== undefined) {
    return [
      `в назначении ${destination} лежит buf.yaml — это корень модуля buf: вложенный модуль model/ попал бы в его сборку; задайте другой destination`,
    ];
  }
  const problems = [];
  for (const dir of [MODEL_DIR, KIT_DIR]) {
    if ((await stateOf(join(destRoot, dir)))?.isDirectory() === false) {
      problems.push(`${dir} в назначении — не каталог`);
    }
  }
  return problems;
}

/** Запись доставки: осмотр назначения до записи, запись, сверка сумм,
 *  замена прежней доставки, запись доставки, перечень в stdout. */
async function writeDelivery(destRoot, destination, files, reference) {
  const incoming = new Map(files.map((file) => [file.path, file]));

  // Осмотр до записи: назначение годится для доставки; каталоги по пути файлов
  // набора — каталоги, пути набора — обычные файлы или пустые, посторонних
  // файлов нет; иначе отказ без записи.
  const unsuitable = await destinationProblems(destRoot, destination);
  if (unsuitable.length > 0) {
    throw new Rejected(`доставка невозможна: ${unsuitable.join('; ')}`);
  }
  const problems = [];
  const dirs = new Map();
  for (const path of incoming.keys()) {
    for (const dir of ancestorDirs(path)) {
      if (!dirs.has(dir)) {
        dirs.set(dir, path);
      }
    }
  }
  for (const [dir, path] of dirs) {
    if ((await stateOf(join(destRoot, dir)))?.isDirectory() === false) {
      problems.push(`${dir} — не каталог, а доставка пишет в него ${path}`);
    }
  }

  const record = await readRecord(destRoot);
  const recorded = new Set(record === undefined ? [] : record.files.map((file) => file.path));
  const existing = new Set();
  for (const dir of [MODEL_DIR, KIT_DIR]) {
    for (const path of await listEntries(join(destRoot, dir), dir)) {
      existing.add(path);
      if (recorded.has(path)) {
        continue;
      }
      const file = incoming.get(path);
      const onDisk = file === undefined ? undefined : await readFile(join(destRoot, path)).catch(() => undefined);
      // Файл по пути набора с тем же содержимым доставка перепишет без изменений.
      if (file !== undefined && onDisk !== undefined && sha256Hex(onDisk) === file.sha256) {
        continue;
      }
      problems.push(
        file === undefined
          ? `${path} — не из комплекта и не записан доставкой`
          : `${path} — не записан доставкой, а содержимое отличается от доставляемого`,
      );
    }
  }
  for (const path of incoming.keys()) {
    const state = await stateOf(join(destRoot, path));
    if (state !== undefined && !state.isFile()) {
      problems.push(`${path} — не обычный файл`);
    }
  }
  if (problems.length > 0) {
    throw new Rejected(
      `в назначении ${destination} есть файлы, которые доставка не записывала:\n  - ${problems.join('\n  - ')}\nуберите их или укажите другой destination`,
    );
  }

  const written = [];
  try {
    for (const file of files) {
      const target = join(destRoot, file.path);
      await mkdir(dirname(target), { recursive: true }).catch((error) => {
        throw environmentFailure('создать каталог для', file.path, error);
      });
      await writeFile(target, file.bytes).catch((error) => {
        throw environmentFailure('записать', file.path, error);
      });
      written.push(file.path);
    }
    await chmod(join(destRoot, KIT_DIR, 'apply.sh'), 0o755).catch((error) => {
      throw environmentFailure('сделать исполняемым', `${KIT_DIR}/apply.sh`, error);
    });

    // Сверка: перечитанный с диска файл равен сумме из манифеста проекта.
    const mismatched = [];
    for (const file of files) {
      const onDisk = await readFile(join(destRoot, file.path)).catch((error) => {
        throw environmentFailure('перечитать', file.path, error);
      });
      if (sha256Hex(onDisk) !== file.sha256) {
        mismatched.push(file.path);
      }
    }
    if (mismatched.length > 0) {
      throw new Rejected(`контрольные суммы на диске не сошлись с манифестом модели:\n  - ${mismatched.join('\n  - ')}`);
    }

    // Прежняя доставка: исчезнувшие из комплекта файлы удаляются, опустевшие каталоги — тоже.
    const removed = [];
    for (const path of recorded) {
      if (incoming.has(path) || !existing.has(path)) {
        continue;
      }
      await rm(join(destRoot, path)).catch((error) => {
        throw environmentFailure('удалить файл прежней доставки', path, error);
      });
      removed.push(path);
    }
    for (const path of removed) {
      let dir = dirname(join(destRoot, path));
      while (dir !== destRoot && dir.startsWith(`${destRoot}/`)) {
        try {
          await rmdir(dir);
        } catch (error) {
          // Непустой или уже убранный каталог остаётся; выше идут только по опустевшим.
          if (error.code === 'ENOTEMPTY' || error.code === 'ENOENT') {
            break;
          }
          throw environmentFailure('убрать опустевший каталог', dir.slice(destRoot.length + 1), error);
        }
        dir = dirname(dir);
      }
    }

    await writeFile(
      join(destRoot, RECORD_NAME),
      `${JSON.stringify(
        {
          version: 1,
          reference,
          files: files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
        },
        null,
        2,
      )}\n`,
      'utf8',
    ).catch((error) => {
      throw environmentFailure('записать запись доставки', RECORD_NAME, error);
    });
    return removed;
  } catch (error) {
    // Неудача посреди записи: файлы этой доставки убираются — назначение не
    // остаётся наполовину записанным. Остальные файлы не трогаются.
    const left = [];
    await Promise.all(
      written.map((path) =>
        rm(join(destRoot, path), { force: true }).catch(() => {
          left.push(path);
        }),
      ),
    );
    const tail = left.length === 0 ? '' : `; не удалось убрать файлы неудачной доставки: ${left.sort().join(', ')}`;
    throw error instanceof Rejected ? new Rejected(error.message + tail) : new EnvironmentFailure(error.message + tail);
  }
}

// Подкоманда deliver: прочитать манифест проекта и файлы из S3 по ссылке,
// собрать манифест комплекта, записать в назначение. К серверу MCP доставка
// не обращается. Всё проверяемое проверяется до первой записи.
async function runDeliver(rest) {
  const { positional: [argsJson] } = parseTail(rest, 1);
  const input = parseJson(argsJson);
  const keys = input !== null && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (keys.length !== 2 || !keys.includes('reference') || !keys.includes('destination') || typeof input.destination !== 'string') {
    throw new Error(`${DELIVERY_ARGS}\n${USAGE}`);
  }
  const reference = referenceOf(input);
  const destination = destinationOf(input.destination);
  const { project } = reference;
  const addressRoot = `models/${project}`;

  const s3 = readS3Environment();

  // Манифест проекта замыкает публикацию: один, в корне адреса проекта; его
  // сумма — в ссылке.
  const manifestBytes = await s3GetObject(s3, `${addressRoot}/manifest.json`);
  if (manifestBytes === null) {
    throw new Rejected(`Версия модели проекта ${project} не опубликована: манифеста в корне адреса ${addressRoot} нет`);
  }
  if (sha256Hex(manifestBytes) !== reference.sha256) {
    throw new Rejected('сумма манифеста проекта разошлась со ссылкой');
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch (error) {
    throw new Rejected(`манифест проекта не разбирается: ${error.message}`);
  }

  // Раскладка манифеста: мост понимает только раскладку 5 — манифест в корне
  // адреса проекта, записи — пути от корня бакета. Иная раскладка или без
  // поля — отказ до записи.
  if (manifest?.layout !== LAYOUT) {
    throw new Rejected(`манифест проекта называет раскладку ${manifest?.layout ?? 'без номера'} — мост её не поддерживает; ${UPDATE_WORKFLOW}`);
  }
  if (manifest.project !== project || manifest.version !== reference.version) {
    throw new Rejected('манифест проекта называет другой проект или версию');
  }

  // Скачивание по перечню манифеста — каждый файл по пути записи от корня
  // бакета; приёмка — суммы и размеры.
  const downloaded = new Map();
  for (const entry of manifest.files) {
    if (!safeRelative(entry?.path)) {
      continue;
    }
    const bytes = await s3GetObject(s3, entry.path);
    if (bytes !== null) {
      downloaded.set(entry.path, bytes);
    }
  }
  const accepted = acceptManifest(manifest, downloaded);

  // Правило раскладки: путь в комплекте выводится из пути манифеста; путь
  // вне правила и два файла на один путь комплекта — отказ до записи.
  const problems = [];
  const placed = [];
  const kitPaths = new Set();
  for (const file of accepted) {
    let kitPath;
    try {
      kitPath = kitPathOf(project, file.path);
    } catch {
      problems.push(`манифест проекта: путь вне правила раскладки: ${file.path}`);
      continue;
    }
    if (kitPaths.has(kitPath) || kitPath === KIT_MANIFEST) {
      problems.push(`манифест проекта: два файла — один путь в комплекте: ${kitPath}`);
      continue;
    }
    kitPaths.add(kitPath);
    placed.push({ ...file, kitPath });
  }

  // Упаковка: записи kit/<сумма>/<файл> называют сумму описания kit.json;
  // описание сверяется с манифестом и даёт манифесту комплекта команды
  // наката и параметры потребителя.
  const packaging = await readPackaging(s3, placed.filter((file) => file.path.startsWith(`${PACKAGING_DIR}/`)));
  problems.push(...packaging.problems);

  // Полнота: proto-файл — в пространстве имён проекта; остальное прежнее.
  reject([...problems, ...completenessProblems(placed.map((file) => file.kitPath), project)]);

  // Манифест комплекта — последним: из записей манифеста проекта, себя не
  // перечисляет.
  const kitFiles = placed
    .filter((file) => file.kitPath.startsWith(`${KIT_DIR}/`))
    .map((file) => ({ path: file.kitPath, sha256: file.sha256, size: file.size }));
  const kitManifest = assembleKitManifest(kitFiles, packaging.description, reference);
  const files = [
    ...placed.map((file) => ({
      path: file.kitPath,
      bytes: file.bytes,
      sha256: file.sha256,
      size: file.size,
      source: file.kitPath.startsWith(`${MODEL_DIR}/`) ? MODEL_DIR : KIT_DIR,
    })),
    { ...kitManifest, source: KIT_DIR },
  ];
  const removed = await writeDelivery(resolve(destination), destination, files, reference);

  process.stdout.write(
    `${JSON.stringify(
      {
        destination,
        files: files.map((file) => ({ path: file.path, source: file.source, size: file.size, sha256: file.sha256 })),
        removed,
      },
      null,
      2,
    )}\n`,
  );
  process.exitCode = 0;
}

// Подкоманда inspect: годится ли назначение для доставки — без обращения к серверу.
async function runInspect(rest) {
  const { positional: [value] } = parseTail(rest, 1);
  const destination = destinationOf(value);
  const problems = await destinationProblems(resolve(destination), destination);
  if (problems.length > 0) {
    throw new Rejected(`назначение не подходит для доставки:\n  - ${problems.join('\n  - ')}`);
  }
  process.stdout.write(`${JSON.stringify({ destination })}\n`);
  process.exitCode = 0;
}

/** Запуск подкоманды: разбор argv по имени; ошибка без типа — код 3. */
export async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (subcommand === 'call') {
    await runCall(rest);
  } else if (subcommand === 'deliver') {
    await runDeliver(rest);
  } else if (subcommand === 'inspect') {
    await runInspect(rest);
  } else {
    throw new Error(USAGE);
  }
}

// Мост запускается файлом — выполняет подкоманду; импортированный модуль
// ничего не выполняет — так тест прогоняет вектор подписи через копию моста.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = error instanceof Rejected ? 4 : error instanceof EnvironmentFailure ? 2 : 3;
  }
}
