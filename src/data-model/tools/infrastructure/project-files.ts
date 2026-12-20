// Чтение материала проекта: buf.yaml, vendor/** и proto/** — черновик,
// модуль модели целиком; apply-data/** — Данные наката. Файл конфигурации
// целей больше не существует и не читается. Пути — относительно каталога
// проекта, у каждого файла размер, контрольная сумма SHA-256 и содержимое.
// Материала нет — пустой перечень, не отказ: «выводить нечего» — результат,
// по которому процесс ветвится.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { ProjectFile, ProjectFiles } from '../application/contracts.ts';

/** Файлы модуля модели в корне каталога проекта. */
const MODULE_ROOT_FILES = ['buf.yaml'] as const;

export interface ProjectFilesOptions {
  /** Корень forge: каталог проекта задаётся относительно него. */
  readonly forgeRoot: string;
}

export class DirectoryProjectFiles implements ProjectFiles {
  private readonly options: ProjectFilesOptions;

  constructor(options: ProjectFilesOptions) {
    this.options = options;
  }

  async readDraft(project: string): Promise<readonly ProjectFile[]> {
    const projectDir = resolve(this.options.forgeRoot, project);
    const files: ProjectFile[] = [];
    for (const name of MODULE_ROOT_FILES) {
      const file = await this.readFile(join(projectDir, name), projectDir);
      if (file !== undefined) {
        files.push(file);
      }
    }
    files.push(...(await this.readTree(join(projectDir, 'proto'), projectDir)));
    files.push(...(await this.readTree(join(projectDir, 'vendor'), projectDir)));
    return files;
  }

  async readApplyData(project: string): Promise<readonly ProjectFile[]> {
    const projectDir = resolve(this.options.forgeRoot, project);
    return this.readTree(join(projectDir, 'apply-data'), projectDir);
  }

  /** Один файл; отсутствие — undefined, чтение сбой — пустой перечень. */
  private async readFile(absolutePath: string, projectDir: string): Promise<ProjectFile | undefined> {
    const content = await readFile(absolutePath, 'utf8').catch((): undefined => undefined);
    if (content === undefined) {
      return undefined;
    }
    return describe(relative(projectDir, absolutePath), content);
  }

  /** Каталог рекурсивно в порядке имён; отсутствие каталога — пустой перечень. */
  private async readTree(dir: string, projectDir: string): Promise<readonly ProjectFile[]> {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return [];
    }
    const files: ProjectFile[] = [];
    for (const entry of entries.sort()) {
      const child = join(dir, entry);
      let childEntries: string[] | undefined;
      try {
        childEntries = await readdir(child);
      } catch {
        childEntries = undefined;
      }
      if (childEntries !== undefined) {
        files.push(...(await this.readTree(child, projectDir)));
      } else {
        const file = await this.readFile(child, projectDir);
        if (file !== undefined) {
          files.push(file);
        }
      }
    }
    return files;
  }
}

function describe(path: string, content: string): ProjectFile {
  return {
    path,
    size: Buffer.byteLength(content, 'utf8'),
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    content,
  };
}
