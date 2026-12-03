// Каталог результата apply-data/ в корне моделируемого проекта (D5).
// Инструмент владеет каталогом: перезаписывает файлы и удаляет устаревшие;
// вне каталога ничего не трогает.

import { mkdir, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { ResultFile, ResultWriter } from '../application/contracts.ts';

export class DirectoryResultWriter implements ResultWriter {
  private readonly root: string;

  constructor(projectDir: string) {
    this.root = resolve(projectDir, 'apply-data');
  }

  async write(files: readonly ResultFile[]): Promise<void> {
    const keep = new Set(files.map((f) => resolve(this.root, f.path)));

    await this.removeStale(keep);
    for (const file of files) {
      const target = resolve(this.root, file.path);
      if (!this.insideRoot(target)) {
        throw new Error(`путь результата вне каталога: ${file.path}`);
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, 'utf8');
    }
  }

  private insideRoot(path: string): boolean {
    const rel = relative(this.root, path);
    return rel !== '' && !rel.startsWith('..') && !rel.startsWith(`..${sep}`);
  }

  /** Удаляет файлы без соответствия в модели и опустевшие каталоги. */
  private async removeStale(keep: ReadonlySet<string>): Promise<void> {
    const existingFiles: string[] = [];
    const existingDirs: string[] = [];

    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return; // каталога ещё нет
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          existingDirs.push(full);
          await walk(full);
        } else {
          existingFiles.push(full);
        }
      }
    };
    await walk(this.root);

    for (const file of existingFiles) {
      if (!keep.has(file)) {
        await unlink(file);
      }
    }
    // Опустевшие каталоги — снизу вверх.
    for (const dir of existingDirs.sort((a, b) => b.length - a.length)) {
      const remaining = await readdir(dir).catch(() => ['x']);
      if (remaining.length === 0) {
        await rmdir(dir).catch(() => undefined);
      }
    }
  }
}
