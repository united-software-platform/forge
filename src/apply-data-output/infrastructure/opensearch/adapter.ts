// Адаптер поисковой цели: Index JSON — тело запроса создания индекса,
// файл на индекс (D7). Anti-Corruption Layer для форматов OpenSearch.

import type {
  OpensearchTargetAdapter,
  ResultFile,
} from '../../application/contracts.ts';
import type { DomainModel } from '../../../data-model/domain/model.ts';
import { toSnakeCase } from '../../../data-model/domain/naming.ts';
import { opensearchPropertyType } from '../../../target-dictionary/opensearch.ts';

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
