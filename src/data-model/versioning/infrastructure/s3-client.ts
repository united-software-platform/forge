// Клиент S3 на fetch: пять операций — голова бакета, создать бакет, получить,
// записать и удалить объект. Адресация ключей в пути запроса: /<бакет>/<ключ>;
// подпись SigV4 — s3-signature.ts. Ошибки: 403 — доступ не выдан, недоступный
// адрес и прочие ответы — ошибка окружения с причиной (код возврата 2).
// Ключи доступа приходят только переменными окружения — не аргументами.

import { EnvironmentError } from '../../shared/index.ts';
import { amzTimestamp, signS3Request } from './s3-signature.ts';

/** Предел ожидания одного запроса к S3. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Пять операций хранилища: голова бакета, создать бакет, получить, записать
 *  и удалить объект — всё, что нужно операции; реализация — S3Client. */
export interface S3ObjectStore {
  headBucket(): Promise<boolean>;
  createBucket(): Promise<void>;
  getObject(key: string): Promise<Uint8Array | null>;
  putObject(key: string, bytes: Uint8Array): Promise<void>;
  deleteObject(key: string): Promise<void>;
}

export interface S3ClientOptions {
  /** Адрес S3, например http://127.0.0.1:9000. */
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKey: string;
  readonly secretKey: string;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

/** Клиент S3: операции без пакетов — fetch и подпись SigV4. */
export class S3Client implements S3ObjectStore {
  private readonly options: S3ClientOptions;
  private readonly host: string;
  private readonly timeoutMs: number;

  constructor(options: S3ClientOptions) {
    this.options = options;
    const url = new URL(options.endpoint);
    this.host = url.port === '' ? url.hostname : `${url.hostname}:${url.port}`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Бакет есть — true, бакета нет — false; отказ доступа — ошибка. */
  async headBucket(): Promise<boolean> {
    const response = await this.request('HEAD', `/${this.options.bucket}/`, EMPTY);
    if (response.status === 404) {
      return false;
    }
    await this.requireOk(response, 'голова бакета');
    return true;
  }

  /** Создание бакета; уже существующий — не ошибка. */
  async createBucket(): Promise<void> {
    const response = await this.request('PUT', `/${this.options.bucket}/`, EMPTY);
    if (response.status === 409) {
      return;
    }
    await this.requireOk(response, 'создание бакета');
  }

  /** Объект по ключу; отсутствие — null, не ошибка. */
  async getObject(key: string): Promise<Uint8Array | null> {
    const response = await this.request('GET', this.objectPath(key), EMPTY);
    if (response.status === 404) {
      return null;
    }
    await this.requireOk(response, `чтение ${key}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  /** Запись объекта; ключи — сегменты строчных букв, цифр и дефисов
   *  с косой чертой — кодирование пути не требуется. */
  async putObject(key: string, bytes: Uint8Array): Promise<void> {
    const response = await this.request('PUT', this.objectPath(key), bytes);
    await this.requireOk(response, `запись ${key}`);
  }

  /** Удаление объекта; отсутствие — не ошибка, удаление идемпотентно. */
  async deleteObject(key: string): Promise<void> {
    const response = await this.request('DELETE', this.objectPath(key), EMPTY);
    if (response.status === 404) {
      return;
    }
    await this.requireOk(response, `удаление ${key}`);
  }

  /** Путь объекта: /<бакет>/<ключ>. */
  private objectPath(key: string): string {
    return `/${this.options.bucket}/${key}`;
  }

  /** Запрос с подписью и пределом ожидания; сеть недоступна — ошибка
   *  окружения с адресом. Соединения не держатся: Keep-Alive закрывается,
   *  чтобы серверы тестов завершались без ожидания. */
  private async request(method: string, path: string, payload: Uint8Array): Promise<Response> {
    const amzDate = amzTimestamp((this.options.now ?? (() => new Date()))());
    const headers = signS3Request({
      method,
      host: this.host,
      path,
      payload,
      amzDate,
      credentials: {
        accessKey: this.options.accessKey,
        secretKey: this.options.secretKey,
        region: this.options.region,
        service: 's3',
      },
    });
    let response: Response;
    try {
      response = await fetch(`${this.options.endpoint}${path}`, {
        method,
        headers: { ...headers, connection: 'close' },
        body: method === 'PUT' ? payload : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      throw new EnvironmentError(`S3 недоступен: ${this.options.endpoint} (${cause})`);
    }
    return response;
  }

  /** Ответ обязан быть успешным: 403 — доступ не выдан, прочее — причина
   *  с кодом ответа и телом. */
  private async requireOk(response: Response, action: string): Promise<void> {
    if (response.status >= 200 && response.status < 300) {
      return;
    }
    if (response.status === 401 || response.status === 403) {
      throw new EnvironmentError(
        `S3 отказал в доступе при ${action}: проверьте ключи FORGE_S3_ACCESS_KEY и FORGE_S3_SECRET_KEY — доступ выдаёт администратор`,
      );
    }
    const body = (await response.text().catch(() => '')).slice(0, 300);
    throw new EnvironmentError(`S3 ответил ${response.status} при ${action}: ${body}`);
  }
}

const EMPTY = new Uint8Array(0);
