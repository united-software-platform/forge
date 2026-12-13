// Сборка комплекта — одна на обе формы, каталог и документ: файлы Данных
// наката и пакеты драйвера идут байт-в-байт с сохранением относительных
// путей, рядом — инструкция и сценарий наката из шаблонов; манифест
// собирается по файлам комплекта (SHA-256 и размер). Манифест не содержит
// сам себя и идёт последним.

import { createHash } from 'node:crypto';
import type {
  KitContents,
  KitFile,
  KitManifest,
  KitManifestEntry,
} from '../../application/contracts.ts';
import {
  KIT_APPLY_COMMANDS,
  KIT_CONSUMER_PARAMETERS,
  renderApplyScript,
  renderKitReadme,
} from './templates.ts';

/** Собранный комплект: файлы в порядке записи и манифест. */
export interface AssembledKit {
  readonly files: readonly KitFile[];
  readonly manifest: KitManifest;
}

export function assembleKit(contents: KitContents): AssembledKit {
  const files: KitFile[] = [
    ...contents.dataFiles,
    ...contents.driverFiles,
    { path: 'README.md', bytes: new TextEncoder().encode(renderKitReadme(contents.origin)) },
    { path: 'apply.sh', bytes: new TextEncoder().encode(renderApplyScript()) },
  ];
  const entries: KitManifestEntry[] = files.map((file) => ({
    path: file.path,
    sha256: sha256(file.bytes),
    size: file.bytes.length,
  }));
  const manifest: KitManifest = {
    origin: contents.origin,
    files: entries,
    applyCommands: KIT_APPLY_COMMANDS,
    consumerParameters: KIT_CONSUMER_PARAMETERS,
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  return {
    files: [...files, { path: 'manifest.json', bytes: new TextEncoder().encode(manifestJson) }],
    manifest,
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
