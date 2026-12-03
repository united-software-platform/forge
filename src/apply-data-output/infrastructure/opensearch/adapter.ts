// Адаптер поисковой цели: Index JSON — тело запроса создания индекса,
// файл на индекс (D7). Anti-Corruption Layer для форматов OpenSearch.

import type {
  OpensearchTargetAdapter,
  ResultFile,
} from '../../application/contracts.ts';
import type { AttributeType, DomainModel } from '../../domain/model.ts';
import { toSnakeCase } from '../../domain/naming.ts';

/** Отображение типа словаря в тип поля OpenSearch. */
export function opensearchPropertyType(type: AttributeType): unknown {
  switch (type.kind) {
    case 'identifier':
    case 'enum':
      return { type: 'keyword' };
    case 'scalar':
      switch (type.scalar) {
        case 'string':
          return { type: 'text', fields: { keyword: { type: 'keyword' } } };
        case 'int32':
          return { type: 'integer' };
        case 'int64':
          return { type: 'long' };
        case 'float':
          return { type: 'float' };
        case 'double':
          return { type: 'double' };
        case 'bool':
          return { type: 'boolean' };
        case 'bytes':
          return { type: 'binary' };
      }
    case 'timestamp':
    case 'date':
      return { type: 'date' };
  }
}

export class OpensearchIndexAdapter implements OpensearchTargetAdapter {
  render(
    model: DomainModel,
    target: { readonly indexPrefix: string },
  ): readonly ResultFile[] {
    return model.entities.map((entity) => {
      const indexName = `${target.indexPrefix}${toSnakeCase(entity.name)}`;
      const body = {
        settings: {
          index: { number_of_shards: 1, number_of_replicas: 0 },
        },
        mappings: {
          properties: Object.fromEntries(
            entity.attributes.map((attribute) => [
              attribute.name,
              opensearchPropertyType(attribute.type),
            ]),
          ),
        },
      };
      return {
        path: `opensearch/${indexName}.json`,
        content: `${JSON.stringify(body, null, 2)}\n`,
      };
    });
  }
}
