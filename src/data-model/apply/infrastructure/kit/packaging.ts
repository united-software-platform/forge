// Упаковка комплекта — одна на все комплекты: инструкция README.md,
// сценарий наката apply.sh и пакеты драйвера из liquibase_libs/. Описание
// упаковки kit.json перечисляет файлы с суммами и размерами и называет
// команды наката и параметры потребителя. Каталог упаковки в S3 называется
// суммой SHA-256 канонических байт описания — той же упаковке одна сумма,
// изменённой упаковке — другая, без номеров версий forge.

import { createHash } from 'node:crypto';
import type {
  KitApplyCommand,
  KitConsumerParameter,
  KitFile,
  KitManifestEntry,
  KitPackaging,
} from '../../application/contracts.ts';
import { KIT_APPLY_COMMANDS, KIT_CONSUMER_PARAMETERS, renderKitReadme } from './templates.ts';

/** Описание упаковки kit.json: файлы с суммами и размерами, команды наката
 *  и параметры потребителя — всё, что проверяет читатель упаковки. */
export interface KitPackagingDescription {
  readonly files: readonly KitManifestEntry[];
  readonly applyCommands: readonly KitApplyCommand[];
  readonly consumerParameters: readonly KitConsumerParameter[];
}

/** Сборка упаковки: шаблоны и пакеты драйвера, рядом — kit.json. Сценарий
 *  наката приходит байтами: сумма описания зависит от него, проверка
 *  подставляет изменённый сценарий. */
export function assembleKitPackaging(input: {
  readonly script: string;
  readonly driverFiles: readonly KitFile[];
}): KitPackaging {
  const packaged: readonly KitFile[] = [
    { path: 'README.md', bytes: new TextEncoder().encode(renderKitReadme()) },
    { path: 'apply.sh', bytes: new TextEncoder().encode(input.script) },
    ...input.driverFiles,
  ];
  const description: KitPackagingDescription = {
    files: packaged.map((file) => ({ path: file.path, sha256: sha256(file.bytes), size: file.bytes.length })),
    applyCommands: KIT_APPLY_COMMANDS,
    consumerParameters: KIT_CONSUMER_PARAMETERS,
  };
  return {
    files: [...packaged, { path: 'kit.json', bytes: new TextEncoder().encode(`${JSON.stringify(description, null, 2)}\n`) }],
    sha256: sha256(canonicalBytes(description)),
  };
}

/** Канонические байты описания: JSON без пробелов, порядок ключей —
 *  порядок построения. */
function canonicalBytes(description: KitPackagingDescription): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(description));
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
