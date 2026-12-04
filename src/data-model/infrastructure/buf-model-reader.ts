// Чтение Модели данных: вызов buf build -o -#format=json в каталоге моделируемого
// проекта и разбор дескрипторов в нейтральные исходные типы Домена (D2).

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelReader, ModelReadResult } from '../application/contracts.ts';
import { EnvironmentError } from '../application/errors.ts';
import type {
  ModelSource,
  SourceEnum,
  SourceField,
  SourceFile,
  SourceMessage,
} from '../domain/source.ts';

/** Поля дескриптора из вывода buf, которые нужны словарю. */
interface DescriptorField {
  name?: string;
  number?: number;
  label?: string;
  type?: string;
  typeName?: string;
  proto3Optional?: boolean;
  oneofIndex?: number;
}

interface DescriptorMessage {
  name?: string;
  field?: DescriptorField[];
  nestedType?: DescriptorMessage[];
  options?: { mapEntry?: boolean };
}

interface DescriptorEnum {
  name?: string;
  value?: { name?: string; number?: number }[];
}

export interface DescriptorFile {
  name?: string;
  package?: string;
  messageType?: DescriptorMessage[];
  enumType?: DescriptorEnum[];
  sourceCodeInfo?: { location?: { path?: number[]; span?: number[] }[] };
}

export class BufModelReader implements ModelReader {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async read(): Promise<ModelReadResult> {
    const protoDir = join(this.projectDir, 'proto');
    if (!existsSync(protoDir) || (await listProtoFiles(protoDir)).length === 0) {
      return { kind: 'empty' };
    }

    const json = await this.runBufBuild();
    const files = parseBufImage(json, this.projectDir).files;
    return { kind: 'module', source: { files } satisfies ModelSource };
  }

  private runBufBuild(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = spawn(
        'buf',
        ['build', '-o', '-#format=json'],
        { cwd: this.projectDir },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
      child.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          reject(new EnvironmentError('buf не найден: закрепите инструмент задачей mise install'));
        } else {
          reject(new EnvironmentError(`не удалось запустить buf: ${err.message}`));
        }
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve(stdout);
        } else {
          reject(
            new EnvironmentError(
              `buf build завершился ошибкой (код ${code ?? 'без кода'}): ${stderr.trim()}`,
            ),
          );
        }
      });
    });
  }

}

/** Разбирает образ сборки buf в источник Домена; берутся только файлы модуля. */
export function parseBufImage(json: string, projectDir: string): ModelSource {
  const image = JSON.parse(json) as { file?: DescriptorFile[] };
  const files = (image.file ?? [])
    .filter((f) => f.name !== '' && existsSync(join(projectDir, 'proto', f.name ?? '')))
    .map((f) => descriptorToSourceFile(f))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return { files };
}

/** Дескриптор файла buf в нейтральном исходном типе Домена. */
export function descriptorToSourceFile(file: DescriptorFile): SourceFile {
  const pkg = file.package ?? '';
  const fullNameOf = (name: string): string =>
    pkg === '' ? name : `${pkg}.${name}`;
  const lineByPath = buildLineIndex(file);

  const mapEntryTypes = new Set<string>();
  for (const message of file.messageType ?? []) {
    collectMapEntries(message, fullNameOf, mapEntryTypes);
  }

  const messages: SourceMessage[] = (file.messageType ?? []).map(
    (message, messageIndex) => ({
      name: message.name ?? '',
      fullName: fullNameOf(message.name ?? ''),
      line: lineByPath.get(`4.${messageIndex}`) ?? 0,
      fields: (message.field ?? []).map((field, fieldIndex) => ({
        name: field.name ?? '',
        number: field.number ?? 0,
        label: field.label ?? 'LABEL_OPTIONAL',
        type: field.type ?? 'TYPE_UNKNOWN',
        typeName: field.typeName,
        proto3Optional: field.proto3Optional,
        inOneof: field.oneofIndex !== undefined,
        mapEntryTarget:
          field.typeName !== undefined &&
          mapEntryTypes.has(field.typeName.slice(1)),
        line: lineByPath.get(`4.${messageIndex}.2.${fieldIndex}`) ?? 0,
      })),
    }),
  );

  const enums: SourceEnum[] = (file.enumType ?? []).map((en, enumIndex) => ({
    name: en.name ?? '',
    fullName: fullNameOf(en.name ?? ''),
    line: lineByPath.get(`5.${enumIndex}`) ?? 0,
    values: (en.value ?? []).map((value) => ({
      name: value.name ?? '',
      number: value.number ?? 0,
    })),
  }));

  return { name: file.name ?? '', package: pkg, messages, enums };
}

/** Индекс путей sourceCodeInfo -> строка объявления (1-based). */
function buildLineIndex(file: DescriptorFile): Map<string, number> {
  const index = new Map<string, number>();
  for (const location of file.sourceCodeInfo?.location ?? []) {
    const key = (location.path ?? []).join('.');
    if (key === '' || location.span === undefined) continue;
    if (!index.has(key)) {
      index.set(key, location.span[0] + 1);
    }
  }
  return index;
}

/** Полные имена вложенных сообщений с option mapEntry (синтезированные картами). */
function collectMapEntries(
  message: DescriptorMessage,
  fullNameOf: (name: string) => string,
  found: Set<string>,
): void {
  for (const nested of message.nestedType ?? []) {
    if (nested.options?.mapEntry === true && nested.name !== undefined) {
      found.add(`${fullNameOf(message.name ?? '')}.${nested.name}`);
    }
    collectMapEntries(
      nested,
      (name: string) => `${fullNameOf(message.name ?? '')}.${name}`,
      found,
    );
  }
}

export async function listProtoFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await listProtoFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith('.proto')) {
      found.push(full);
    }
  }
  return found;
}
