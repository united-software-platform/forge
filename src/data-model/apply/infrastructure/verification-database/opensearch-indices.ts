// Реализация порта SearchIndices над fetch: перечень индексов _cat/indices,
// фильтр «с префикса Проверочной базы данных и не системный», удаление
// и создание индекса. Авторизация — Basic admin из секрета окружения.
// Причина недоступности дополняется кодом недоверенного сертификата:
// оба выхода называются — доверить сертификат окружению или отключить
// проверку переменной окружения процесса (у команды флага нет).

import { EnvironmentError } from '../../../shared/index.ts';
import type { SearchIndices } from '../../application/contracts.ts';

/** Коды причины ошибки TLS, означающие недоверенный сертификат службы. */
const CERTIFICATE_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

export interface OpensearchIndicesConfig {
  readonly host: string;
  readonly port: number;
  readonly adminPassword: string;
  readonly indexPrefix: string;
}

export class OpensearchVerificationIndices implements SearchIndices {
  private readonly config: OpensearchIndicesConfig;

  constructor(config: OpensearchIndicesConfig) {
    this.config = config;
  }

  /** Несистемные индексы с префиксом Проверочной базы данных. */
  async list(): Promise<readonly string[]> {
    const response = await this.request('/_cat/indices?h=index&format=json', {});
    if (!response.ok) {
      throw new EnvironmentError(
        `OpenSearch не отдал перечень индексов: HTTP ${response.status} ${await response.text()}`,
      );
    }
    const body = (await response.json()) as { index?: unknown }[];
    return body
      .map((row) => row.index)
      .filter((name): name is string => typeof name === 'string')
      .filter((name) => name.startsWith(this.config.indexPrefix) && !name.startsWith('.'));
  }

  async remove(indexName: string): Promise<void> {
    const response = await this.request(`/${encodeURIComponent(indexName)}`, { method: 'DELETE' });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${await response.text()}`);
    }
  }

  async create(indexName: string, body: string): Promise<void> {
    const response = await this.request(`/${encodeURIComponent(indexName)}`, {
      method: 'PUT',
      body,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${await response.text()}`);
    }
  }

  async applyMapping(indexName: string, body: string): Promise<void> {
    const response = await this.request(`/${encodeURIComponent(indexName)}/_mapping`, {
      method: 'PUT',
      body,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${await response.text()}`);
    }
  }

  private async request(
    path: string,
    init: { method?: string; body?: string },
  ): Promise<Response> {
    try {
      return await fetch(`https://${this.config.host}:${this.config.port}${path}`, {
        method: init.method ?? 'GET',
        headers: this.headers(),
        body: init.body,
      });
    } catch (error) {
      throw new EnvironmentError(
        `Служба OpenSearch (порт ${this.config.port}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${reasonOf(error)}.${this.tlsCause(error)}`,
      );
    }
  }

  private headers(): Record<string, string> {
    return {
      authorization: 'Basic ' + Buffer.from(`admin:${this.config.adminPassword}`).toString('base64'),
      'content-type': 'application/json',
    };
  }

  /** Дополнение причины кодом недоверенного сертификата — чтобы вызвавший
   *  видел, дело в сертификате; пустая строка, когда причина иная. */
  private tlsCause(error: unknown): string {
    const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
    const code = typeof cause?.code === 'string' ? cause.code : '';
    if (!CERTIFICATE_CODES.has(code)) {
      return '';
    }
    return (
      ` Сертификат OpenSearch не доверен (${code}): доверьте его окружению (NODE_EXTRA_CA_CERTS)` +
      ' или выставьте NODE_TLS_REJECT_UNAUTHORIZED=0 в окружении процесса — отключение проверки сертификата.'
    );
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
