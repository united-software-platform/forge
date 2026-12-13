// Писатель комплекта: собирает комплект общей сборкой и записывает файлы
// байт-в-байт с сохранением относительных путей; сценарий наката —
// исполняемым. Манифест идёт в сборке последним файлом.

import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import type { KitContents, KitManifest, KitWriter } from '../../application/contracts.ts';
import { assembleKit } from './assembly.ts';

export class DirectoryKitWriter implements KitWriter {
  private readonly destDir: string;

  constructor(destDir: string) {
    this.destDir = resolve(destDir);
  }

  async write(contents: KitContents): Promise<KitManifest> {
    const { files, manifest } = assembleKit(contents);
    for (const file of files) {
      const target = resolve(this.destDir, file.path);
      this.assertInside(target, file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.bytes);
    }
    await chmod(resolve(this.destDir, 'apply.sh'), 0o755);
    return manifest;
  }

  private assertInside(target: string, path: string): void {
    const rel = relative(this.destDir, target);
    if (rel === '' || rel.startsWith('..') || rel.startsWith(`..${sep}`)) {
      throw new Error(`путь комплекта вне каталога: ${path}`);
    }
  }
}
