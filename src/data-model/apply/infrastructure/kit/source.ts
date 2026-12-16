// Источник раскладки комплекта: файлы Данных наката каталога результата
// и пакеты драйвера PostgreSQL из liquibase_libs/ каталога запуска forge —
// те, которыми шёл Накат. Каталог результата — либо моделируемый проект
// (раскладка в его apply-data/), либо снимок (раскладка в самом каталоге).
// Чтение бинарное: файлы уходят в комплект байт-в-байт.

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { EnvironmentError } from '../../../shared/index.ts';
import type { ApplyDataLayout, ApplyDataLayoutSource, KitFile } from '../../application/contracts.ts';

/** Рекурсивный обход каталога: файлы с путями относительно корня. */
async function walkFiles(root: string, dir = root): Promise<KitFile[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: KitFile[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(root, full)));
    } else if (entry.isFile()) {
      files.push({ path: relative(root, full).split('\\').join('/'), bytes: await readFile(full) });
    }
  }
  return files;
}

export class DirectoryLayoutSource implements ApplyDataLayoutSource {
  private readonly resultDir: string;
  private readonly liquibaseLibsDir: string;
  private readonly baseKitDir: string | undefined;

  constructor(options: {
    readonly resultDir: string;
    readonly liquibaseLibsDir: string;
    readonly baseKitDir?: string;
  }) {
    this.resultDir = resolve(options.resultDir);
    this.liquibaseLibsDir = resolve(options.liquibaseLibsDir);
    this.baseKitDir = options.baseKitDir === undefined ? undefined : resolve(options.baseKitDir);
  }

  async read(): Promise<ApplyDataLayout> {
    const dataFiles = await walkFiles(await this.resolveLayoutRoot());
    const driverFiles = await this.readDriverFiles();
    const baseKitFiles = this.baseKitDir === undefined ? undefined : await this.readBaseKitFiles();
    return { dataFiles, driverFiles, ...(baseKitFiles === undefined ? {} : { baseKitFiles }) };
  }

  /** Базовый комплект: changeset, Index JSON и дополнения mapping — без
   *  драйвера, инструкции, сценария и манифеста; отсутствующая область —
   *  пуста (комплект прежней Версии модели без дополнений mapping). */
  private async readBaseKitFiles(): Promise<KitFile[]> {
    const files: KitFile[] = [];
    for (const area of ['changelogs', 'opensearch', 'opensearch-mapping'] as const) {
      const areaDir = join(this.baseKitDir as string, area);
      const areaStat = await stat(areaDir).catch(() => undefined);
      if (areaStat?.isDirectory() !== true) continue;
      files.push(...(await walkFiles(areaDir)).map((file) => ({ path: `${area}/${file.path}`, bytes: file.bytes })));
    }
    return files;
  }

  /** Проект — раскладка в apply-data/; снимок — раскладка в самом каталоге. */
  private async resolveLayoutRoot(): Promise<string> {
    const nested = join(this.resultDir, 'apply-data');
    const nestedStat = await stat(nested).catch(() => undefined);
    return nestedStat?.isDirectory() === true ? nested : this.resultDir;
  }

  /** Пакеты драйвера PostgreSQL: пустой или отсутствующий liquibase_libs/ —
   *  ошибка окружения с подсказкой о подготовке. */
  private async readDriverFiles(): Promise<KitFile[]> {
    const libsStat = await stat(this.liquibaseLibsDir).catch(() => undefined);
    if (libsStat?.isDirectory() !== true) {
      throw new EnvironmentError(
        `пакеты драйвера не подготовлены: liquibase_libs/ не найден (ожидался ${this.liquibaseLibsDir}); подготовка — mise run model-apply-data-setup`,
      );
    }
    const jars = await walkFiles(this.liquibaseLibsDir);
    if (jars.length === 0) {
      throw new EnvironmentError(
        `пакеты драйвера не подготовлены: liquibase_libs/ пуст (${this.liquibaseLibsDir}); подготовка — mise run model-apply-data-setup`,
      );
    }
    return jars.map((file) => ({
      path: `liquibase_libs/${file.path}`,
      bytes: file.bytes,
    }));
  }
}
