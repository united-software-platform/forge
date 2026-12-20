// Рабочие каталоги запуска: .tmp/model-work/<идентификатор Изменения модели>/
// внутри корня forge. Запись .forge-work.json связывает каталог с областью
// Изменения модели в S3 и называет проект и модель записи — пакет, в который
// пишет формирование; у каталога импорта модели нет. Файлы базовой Версии
// модели проекта скачиваются в корень каталога. Каталог вне git: .tmp/
// игнорируется. Отметка публикации дописывает в запись сумму манифеста.

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { StoredFile } from '../domain/versioning.ts';
import type { WorkingCopyRecord, WorkingCopies } from '../application/contracts.ts';

/** Имя записи рабочего каталога — в его корне. */
const RECORD_FILE = '.forge-work.json';

export interface DirectoryWorkingCopiesOptions {
  /** Корень forge: рабочий каталог создаётся в его .tmp/model-work/,
   *  пути файлов якоряются к нему. */
  readonly forgeRoot: string;
}

export class DirectoryWorkingCopies implements WorkingCopies {
  private readonly options: DirectoryWorkingCopiesOptions;

  constructor(options: DirectoryWorkingCopiesOptions) {
    this.options = options;
  }

  async create(input: {
    readonly project: string;
    readonly model?: string;
    readonly changeId: string;
    readonly baseManifestSha256?: string;
  }): Promise<{ readonly workDir: string }> {
    const workDir = `.tmp/model-work/${input.changeId}`;
    const absolute = resolve(this.options.forgeRoot, workDir);
    const record: WorkingCopyRecord = {
      project: input.project,
      ...(input.model === undefined ? {} : { model: input.model }),
      changeId: input.changeId,
      ...(input.baseManifestSha256 === undefined ? {} : { baseManifestSha256: input.baseManifestSha256 }),
    };
    await mkdir(absolute, { recursive: true });
    await writeFile(join(absolute, RECORD_FILE), `${JSON.stringify(record)}\n`, 'utf8');
    return { workDir };
  }

  async record(workDir: string): Promise<WorkingCopyRecord | null> {
    const absolute = resolve(this.options.forgeRoot, workDir);
    const content = await readFile(join(absolute, RECORD_FILE), 'utf8').catch((): undefined => undefined);
    if (content === undefined) {
      return null;
    }
    return JSON.parse(content) as WorkingCopyRecord;
  }

  async markPublished(workDir: string, manifestSha256: string): Promise<void> {
    const absolute = resolve(this.options.forgeRoot, workDir);
    const record = await this.record(workDir);
    if (record === null) {
      throw new Error(`в рабочем каталоге нет записи: ${workDir}`);
    }
    const updated: WorkingCopyRecord = { ...record, publishedManifestSha256: manifestSha256 };
    await writeFile(join(absolute, RECORD_FILE), `${JSON.stringify(updated)}\n`, 'utf8');
  }

  async writeFiles(workDir: string, files: readonly StoredFile[]): Promise<void> {
    const absolute = resolve(this.options.forgeRoot, workDir);
    for (const file of files) {
      const target = resolve(absolute, file.path);
      const relativeToWorkDir = relative(absolute, target);
      if (relativeToWorkDir === '' || relativeToWorkDir.startsWith('..')) {
        throw new Error(`путь файла выходит за рабочий каталог: ${file.path}`);
      }
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, file.bytes);
    }
  }

  async remove(workDir: string): Promise<void> {
    const absolute = resolve(this.options.forgeRoot, workDir);
    await rm(absolute, { recursive: true, force: true });
  }
}

/** Источник файлов каталога: модуль модели — buf.yaml, деревья proto/
 *  и vendor/ — без файла конфигурации целей; Данные наката — дерево
 *  apply-data/. Каталог — путь относительно корня forge. Правило то же,
 *  что у инструментов чтения операции «Инструмент»: отбор повторяется,
 *  вынос в корень — с третьим потребителем. */
export class DirectoryWorkingFilesSource {
  private readonly forgeRoot: string;

  constructor(options: { readonly forgeRoot: string }) {
    this.forgeRoot = options.forgeRoot;
  }

  async moduleModelFiles(workDir: string): Promise<readonly StoredFile[]> {
    const dir = resolve(this.forgeRoot, workDir);
    const files: StoredFile[] = [];
    const bytes = await readFile(join(dir, 'buf.yaml')).catch((): undefined => undefined);
    if (bytes !== undefined) {
      files.push({ path: 'buf.yaml', bytes });
    }
    files.push(...(await walk(join(dir, 'proto'), dir)));
    files.push(...(await walk(join(dir, 'vendor'), dir)));
    return files;
  }

  async applyDataFiles(workDir: string): Promise<readonly StoredFile[]> {
    const dir = resolve(this.forgeRoot, workDir);
    return walk(join(dir, 'apply-data'), dir);
  }
}

async function walk(root: string, base: string, dir: string = root): Promise<readonly StoredFile[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((): undefined => undefined);
  if (entries === undefined) {
    return [];
  }
  const files: StoredFile[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(root, base, full)));
    } else if (entry.isFile()) {
      const relativeToBase = relative(base, full).split('\\').join('/');
      files.push({ path: relativeToBase, bytes: await readFile(full) });
    }
  }
  return files;
}
