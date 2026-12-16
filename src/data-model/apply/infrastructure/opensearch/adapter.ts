// Адаптер поисковой цели: Index JSON — тело запроса создания индекса,
// файл на индекс (D7); для Сущностей базового комплекта с новыми Атрибутами —
// файлы дополнений mapping opensearch-mapping/<имя файла Index JSON> с новыми
// полями в properties. Anti-Corruption Layer для форматов OpenSearch.

import type {
  OpensearchTargetAdapter,
  ResultFile,
} from '../../application/contracts.ts';
import type { DomainModel } from '../../../index.ts';
import type { ModelAdditions } from '../../domain/model-additions.ts';
import { opensearchPropertyType } from '../../domain/opensearch.ts';
import { schemaName } from '../../domain/naming.ts';

export class OpensearchIndexAdapter implements OpensearchTargetAdapter {
  render(
    model: DomainModel,
    target: { readonly indexPrefix: string },
    additions?: ModelAdditions,
  ): readonly ResultFile[] {
    const files: ResultFile[] = model.entities.map((entity) => {
      const indexName = `${target.indexPrefix}${schemaName(entity.name)}`;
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

    // Дополнения mapping: только Сущности базового комплекта с новыми
    // Атрибутами — новые Сущности получают полный Index JSON выше.
    if (additions !== undefined) {
      for (const mapping of additions.mapping) {
        const indexName = `${target.indexPrefix}${schemaName(mapping.entityName)}`;
        const body = {
          properties: Object.fromEntries(
            mapping.attributes.map((attribute) => [
              attribute.name,
              opensearchPropertyType(attribute.type),
            ]),
          ),
        };
        files.push({
          path: `opensearch-mapping/${indexName}.json`,
          content: `${JSON.stringify(body, null, 2)}\n`,
        });
      }
    }
    return files;
  }
}
