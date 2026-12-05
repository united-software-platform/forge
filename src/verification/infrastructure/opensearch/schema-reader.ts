// Читатель цели opensearch: GET /<префикс>*/_mapping с базовой аутентификацией
// через встроенный fetch, сертификат проверяется средствами Node (D4).
// Anti-Corruption Layer: ответ _mapping не проникает в Домен [DDD-025..026].
// Настройки индекса и дописанные умолчания не читаются: берутся только type
// и fields свойств. Имена с точки — системные индексы — отсеиваются на клиенте.

import type {
  OpensearchConnection,
  TargetConnection,
  TargetSchemaReader,
} from '../../application/contracts.ts';
import type { ImageAttribute, ImageEntity, TargetImage } from '../../domain/image.ts';
import { opensearchPropertySignature } from './property-signature.ts';

/** Минимальный интерфейс fetch, необходимый читателю; вводится параметром. */
export interface MappingResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export type MappingFetch = (
  url: string,
  init: { readonly method: 'GET'; readonly headers: Record<string, string> },
) => Promise<MappingResponse>;

export class OpensearchSchemaReader implements TargetSchemaReader {
  private readonly fetchMapping: MappingFetch;

  constructor(fetchMapping: MappingFetch = fetch.bind(globalThis)) {
    this.fetchMapping = fetchMapping;
  }

  async read(connection: TargetConnection): Promise<TargetImage> {
    if (connection.kind !== 'opensearch') {
      throw new Error('читатель opensearch получил цель не opensearch');
    }
    const url = `https://${connection.host}:${connection.port}/${connection.indexPrefix}*/_mapping`;
    const authorization =
      'Basic ' +
      Buffer.from(`${connection.user}:${connection.password}`).toString('base64');

    let response;
    try {
      response = await this.fetchMapping(url, { method: 'GET', headers: { authorization } });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `служба OpenSearch (${connection.host}:${connection.port}) недоступна: ${reason}`,
      );
    }
    if (!response.ok) {
      throw new Error(`OpenSearch ответил HTTP ${response.status} на запрос _mapping`);
    }

    const body = JSON.parse(await response.text()) as unknown;
    return buildImage(isRecord(body) ? body : {}, connection.indexPrefix);
  }
}

function buildImage(body: Record<string, unknown>, prefix: string): TargetImage {
  const entities = Object.entries(body)
    // Системные индексы — имена с точки; индексы вне префикса цели исключаются
    // и на клиенте, а не только шаблоном запроса.
    .filter(([name]) => !name.startsWith('.') && name.startsWith(prefix))
    .map(([indexName, value]) => entityOf(indexName, value, prefix))
    .sort(byName);
  return { entities, enumTypes: [] };
}

function entityOf(indexName: string, value: unknown, prefix: string): ImageEntity {
  const mappings = isRecord(value) && isRecord(value.mappings) ? value.mappings : {};
  const properties = isRecord(mappings.properties) ? mappings.properties : {};
  const attributes: ImageAttribute[] = Object.entries(properties)
    .map(([name, property]) => ({
      name,
      type: opensearchPropertySignature(property),
    }))
    .sort(byName);
  return { name: indexName.slice(prefix.length), attributes };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function byName(a: { readonly name: string }, b: { readonly name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}
