// Сборка комплекта — одна на обе формы, каталог и документ: файлы Данных
// наката и пакеты драйвера идут байт-в-байт с сохранением относительных
// путей, рядом — инструкция и сценарий наката из шаблонов; манифест
// собирается по файлам комплекта (SHA-256 и размер). Манифест не содержит
// сам себя и идёт последним. С базовым комплектом комплект накапливает
// changeset: файлы базового комплекта лежат на прежних путях байт-в-байт,
// дополнения mapping одного индекса сливаются в один файл, корневой
// changelog собирается по непустым видам объектов объединения.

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
import { OBJECT_KIND_ORDER, renderRootChangelog } from '../liquibase/root-changelog.ts';

/** Собранный комплект: файлы в порядке записи и манифест. */
export interface AssembledKit {
  readonly files: readonly KitFile[];
  readonly manifest: KitManifest;
}

export function assembleKit(contents: KitContents): AssembledKit {
  const dataFiles = contents.baseKitFiles === undefined
    ? contents.dataFiles
    : mergeWithBaseKit(contents.dataFiles, contents.baseKitFiles);
  const files: KitFile[] = [
    ...dataFiles,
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

/** Накопительное слияние: changeset и Index JSON базового комплекта — на
 *  прежних путях, файлы вывода не уступают своих путей; дополнения mapping
 *  одного индекса — одним файлом со свойствами обоих; корневой changelog —
 *  по непустым видам объединения. */
function mergeWithBaseKit(dataFiles: readonly KitFile[], baseKitFiles: readonly KitFile[]): KitFile[] {
  const merged = new Map<string, Uint8Array>();

  // Changeset базового комплекта — байт-в-байт на прежних путях; корневой
  // changelog базового комплекта не переносится — собирается заново.
  for (const file of baseKitFiles) {
    if (file.path === 'changelogs/root-changelog.xml') continue;
    if (file.path.startsWith('changelogs/') || file.path.startsWith('opensearch/')) {
      merged.set(file.path, file.bytes);
    }
  }

  // Файлы вывода: полные определения поверх базовых, свои пути — свои байты;
  // корневой changelog вывода не переносится — собирается заново по объединению.
  for (const file of dataFiles) {
    if (file.path === 'changelogs/root-changelog.xml') continue;
    merged.set(file.path, file.bytes);
  }

  // Дополнения mapping: базовые свойства, затем новые — одним файлом.
  for (const file of baseKitFiles) {
    if (!file.path.startsWith('opensearch-mapping/')) continue;
    const addition = dataFiles.find((item) => item.path === file.path);
    if (addition === undefined) {
      merged.set(file.path, file.bytes);
      continue;
    }
    merged.set(file.path, mergeMappingAdditions(file.bytes, addition.bytes));
  }

  // Корневой changelog — по непустым видам объектов объединения.
  const kinds = OBJECT_KIND_ORDER.filter((kind) =>
    [...merged.keys()].some((path) => path.startsWith(`changelogs/objects/${kind}/`) && path.endsWith('.sql')),
  );
  const root = renderRootChangelog(kinds);
  return [...merged.entries()].map(([path, bytes]) => ({ path, bytes })).concat([
    { path: root.path, bytes: new TextEncoder().encode(root.content) },
  ]);
}

/** Слияние дополнений mapping одного индекса: свойства базового комплекта,
 *  затем свойства нового дополнения. */
function mergeMappingAdditions(base: Uint8Array, addition: Uint8Array): Uint8Array {
  const baseBody = JSON.parse(new TextDecoder().decode(base)) as { properties?: Record<string, unknown> };
  const additionBody = JSON.parse(new TextDecoder().decode(addition)) as { properties?: Record<string, unknown> };
  const merged = {
    properties: {
      ...(baseBody.properties ?? {}),
      ...(additionBody.properties ?? {}),
    },
  };
  return new TextEncoder().encode(`${JSON.stringify(merged, null, 2)}\n`);
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
