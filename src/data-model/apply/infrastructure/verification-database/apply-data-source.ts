// Реализация порта ApplyDataSource: чтение Данных наката каталога проекта —
// корневой changelog обязан читаться, Index JSON и дополнения mapping
// перечисляются по именам файлов в порядке имён. Отсутствие — ошибка
// окружения с подсказкой вывести Данные наката.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EnvironmentError } from '../../../shared/index.ts';
import type { ApplyDataFiles, ApplyDataSource, IndexFile } from '../../application/contracts.ts';
import { rootChangelogPath } from './liquibase-migrations.ts';

export interface ApplyDataSourceConfig {
  /** Корень forge — для путей в сообщениях относительно него. */
  readonly forgeRoot: string;
  readonly projectDir: string;
}

export class DirectoryApplyDataSource implements ApplyDataSource {
  private readonly config: ApplyDataSourceConfig;

  constructor(config: ApplyDataSourceConfig) {
    this.config = config;
  }

  /** Данные наката на месте: корневой changelog читается; возвращает
   *  Index JSON и дополнения mapping. */
  async read(): Promise<ApplyDataFiles> {
    const changelogPath = rootChangelogPath(this.config.projectDir);
    try {
      await readFile(changelogPath, 'utf8');
    } catch {
      throw new EnvironmentError(
        `Нет данных наката — сначала выведите их задачей model-apply-data: ${relativeToForge(this.config, changelogPath)} не читается`,
      );
    }
    const indices = await readJsonDir(this.config, 'opensearch', 'Index JSON');
    const mappings = await readJsonDir(this.config, 'opensearch-mapping', 'дополнения mapping');
    return { indices, mappings };
  }
}

/** JSON-файлы области по именам: имя индекса без префикса — из имени файла. */
async function readJsonDir(
  config: ApplyDataSourceConfig,
  area: 'opensearch' | 'opensearch-mapping',
  title: string,
): Promise<readonly IndexFile[]> {
  const dir = join(config.projectDir, 'apply-data', area);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    if (area === 'opensearch-mapping') {
      return []; // дополнений может не быть — цель только создаёт индексы
    }
    throw new EnvironmentError(
      `Нет ${title} — сначала выведите данные наката задачей model-apply-data: ${relativeToForge(config, dir)} не читается`,
    );
  }
  const files: IndexFile[] = [];
  for (const entry of entries.sort()) {
    if (!entry.endsWith('.json')) continue;
    files.push({
      name: entry.replace(/\.json$/, ''),
      body: await readFile(join(dir, entry), 'utf8'),
    });
  }
  return files;
}

function relativeToForge(config: ApplyDataSourceConfig, path: string): string {
  return path.startsWith(config.forgeRoot) ? path.slice(config.forgeRoot.length + 1) : path;
}
