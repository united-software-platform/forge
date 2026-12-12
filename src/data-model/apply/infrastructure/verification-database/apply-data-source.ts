// Реализация порта ApplyDataSource: чтение Данных наката каталога проекта —
// корневой changelog обязан читаться, Index JSON перечисляются по именам
// файлов в порядке имён. Отсутствие — ошибка окружения с подсказкой вывести
// Данные наката.

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { EnvironmentError } from '../../../shared/index.ts';
import type { ApplyDataSource, IndexFile } from '../../application/contracts.ts';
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

  /** Данные наката на месте: корневой changelog читается; возвращает Index JSON. */
  async read(): Promise<readonly IndexFile[]> {
    const changelogPath = rootChangelogPath(this.config.projectDir);
    try {
      await readFile(changelogPath, 'utf8');
    } catch {
      throw new EnvironmentError(
        `Нет данных наката — сначала выведите их задачей model-apply-data: ${relative(this.config.forgeRoot, changelogPath)} не читается`,
      );
    }
    const dir = join(this.config.projectDir, 'apply-data', 'opensearch');
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      throw new EnvironmentError(
        `Нет Index JSON — сначала выведите данные наката задачей model-apply-data: ${relative(this.config.forgeRoot, dir)} не читается`,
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
}
