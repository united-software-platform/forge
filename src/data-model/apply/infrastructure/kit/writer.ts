// Писатель комплекта: файлы Данных наката и пакеты драйвера записываются
// байт-в-байт с сохранением относительных путей, рядом — инструкция
// и сценарий наката из шаблонов; манифест собирается по записанным файлам
// (SHA-256 и размер) и пишется последним. Манифест не содержит сам себя.

import { createHash } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import type {
  KitContents,
  KitFile,
  KitManifest,
  KitManifestEntry,
  KitWriter,
} from '../../application/contracts.ts';
import {
  KIT_APPLY_COMMANDS,
  KIT_CONSUMER_PARAMETERS,
  renderApplyScript,
  renderKitReadme,
} from './templates.ts';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export class DirectoryKitWriter implements KitWriter {
  private readonly destDir: string;

  constructor(destDir: string) {
    this.destDir = resolve(destDir);
  }

  async write(contents: KitContents): Promise<KitManifest> {
    const files: KitFile[] = [
      ...contents.dataFiles,
      ...contents.driverFiles,
      { path: 'README.md', bytes: new TextEncoder().encode(renderKitReadme(contents.origin)) },
      { path: 'apply.sh', bytes: new TextEncoder().encode(renderApplyScript()) },
    ];

    const entries: KitManifestEntry[] = [];
    for (const file of files) {
      const target = resolve(this.destDir, file.path);
      this.assertInside(target, file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.bytes);
      entries.push({ path: file.path, sha256: sha256(file.bytes), size: file.bytes.length });
    }
    await chmod(resolve(this.destDir, 'apply.sh'), 0o755);

    const manifest: KitManifest = {
      origin: contents.origin,
      files: entries,
      applyCommands: KIT_APPLY_COMMANDS,
      consumerParameters: KIT_CONSUMER_PARAMETERS,
    };
    await writeFile(
      resolve(this.destDir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    );
    return manifest;
  }

  private assertInside(target: string, path: string): void {
    const rel = relative(this.destDir, target);
    if (rel === '' || rel.startsWith('..') || rel.startsWith(`..${sep}`)) {
      throw new Error(`путь комплекта вне каталога: ${path}`);
    }
  }
}
