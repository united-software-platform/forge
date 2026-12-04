// Запись черновика по дескрипторам (D6): изменённый файл приводится
// к каноническому виду buf format до правки и после неё; позиции владельца
// и импортов берутся из свежей сборки; Атрибут и значение — строкой перед
// закрывающей скобкой владельца, Сущность и перечисление — блоком в конец файла.
// Создание модуля новой модели и удаление созданного делегированы ScaffoldWriter.

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { EnvironmentError } from '../../data-model/application/errors.ts';
import type {
  ModelDraftWriter,
  ModuleScaffold,
  PreviousFileContent,
} from '../domain/draft-writer.ts';
import type { EditPlan } from '../domain/plan.ts';
import { BufRunner } from './buf.ts';
import {
  appendDeclaration,
  attributeFieldLine,
  entityDeclarationLines,
  enumDeclarationLines,
  enumValueLine,
  insertImport,
  insertLinesBefore,
  modelFileHeader,
  protoFieldTypeOf,
} from './proto-file-editor.ts';
import { ScaffoldWriter } from './scaffold-writer.ts';

/** Части дескриптора файла, нужные записи: имена объявлений и позиции sourceCodeInfo. */
interface DescriptorLocation {
  path?: number[];
  span?: number[];
}

interface DescriptorFile {
  name?: string;
  messageType?: { name?: string }[];
  enumType?: { name?: string }[];
  dependency?: string[];
  sourceCodeInfo?: { location?: DescriptorLocation[] };
}

export class FileModelDraftWriter implements ModelDraftWriter {
  private readonly projectDir: string;
  private readonly buf: BufRunner;
  private readonly scaffold: ScaffoldWriter;

  constructor(projectDir: string, scaffold?: ScaffoldWriter) {
    this.projectDir = projectDir;
    this.buf = new BufRunner(projectDir);
    this.scaffold = scaffold ?? new ScaffoldWriter(projectDir);
  }

  async apply(plan: EditPlan): Promise<readonly PreviousFileContent[]> {
    const filePath = join(this.projectDir, plan.file);
    const existed = existsSync(filePath);
    const previous: PreviousFileContent = {
      path: plan.file,
      content: existed ? await readFile(filePath, 'utf8') : undefined,
    };

    if (plan.kind === 'add-entity' || plan.kind === 'add-enum') {
      if (plan.createFile) {
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, modelFileHeader(plan.packageName ?? ''), 'utf8');
      }
    }

    // Канонический вид до правки: закрывающая скобка владельца — на своей строке.
    await this.formatOrFail(plan.file);

    const descriptor = await this.descriptorOf(plan.file);
    let content = await readFile(filePath, 'utf8');

    switch (plan.kind) {
      case 'add-attribute': {
        const endLine = ownerEndLine(descriptor, 'message', plan.entityName);
        if (endLine === undefined) {
          throw new EnvironmentError(`в ${plan.file} не найдено сообщение ${plan.entityName}`);
        }
        content = insertLinesBefore(
          content,
          endLine,
          [
            attributeFieldLine(
              plan.attributeType,
              plan.attributeName,
              plan.number,
              plan.optional,
            ),
          ],
        );
        const { importPath } = protoFieldTypeOf(plan.attributeType);
        if (importPath !== undefined && !(descriptor.dependency ?? []).includes(importPath)) {
          content = insertImport(
            content,
            importPath,
            lastImportEndLine(descriptor),
            packageEndLine(descriptor),
          );
        }
        break;
      }
      case 'add-enum-value': {
        const endLine = ownerEndLine(descriptor, 'enum', plan.enumName);
        if (endLine === undefined) {
          throw new EnvironmentError(`в ${plan.file} не найдено перечисление ${plan.enumName}`);
        }
        content = insertLinesBefore(content, endLine, [
          enumValueLine({ name: plan.valueName, number: plan.number }),
        ]);
        break;
      }
      case 'add-entity':
        content = appendDeclaration(content, entityDeclarationLines(plan.entityName));
        break;
      case 'add-enum':
        content = appendDeclaration(content, enumDeclarationLines(plan.enumName, plan.values));
        break;
    }

    await writeFile(filePath, content, 'utf8');
    await this.formatOrFail(plan.file);
    return [previous];
  }

  async restore(files: readonly PreviousFileContent[]): Promise<void> {
    for (const file of files) {
      const filePath = join(this.projectDir, file.path);
      if (file.content === undefined) {
        await rm(filePath, { force: true });
      } else {
        await writeFile(filePath, file.content, 'utf8');
      }
    }
  }

  async createModule(scaffold: ModuleScaffold): Promise<readonly string[]> {
    return this.scaffold.createModule(scaffold);
  }

  async removeCreated(paths: readonly string[]): Promise<void> {
    return this.scaffold.removeCreated(paths);
  }

  private async formatOrFail(file: string): Promise<void> {
    const result = await this.buf.format(file);
    if (result.kind !== 'ok') {
      const message = result.kind === 'failure' ? result.message : result.diagnostics[0].message;
      throw new EnvironmentError(`buf format не смог привести ${file} к каноническому виду: ${message}`);
    }
  }

  /** Свежие дескрипторы изменяемого файла из сборки модуля. */
  private async descriptorOf(file: string): Promise<DescriptorFile> {
    const build = await this.buf.build();
    if (build.kind !== 'ok') {
      const message = build.kind === 'failure' ? build.message : build.diagnostics[0].message;
      throw new EnvironmentError(`buf build не смог собрать модуль для записи ${file}: ${message}`);
    }
    const image = JSON.parse(build.stdout) as { file?: DescriptorFile[] };
    const moduleRelative = file.replace(/^proto\//, '');
    const descriptor = (image.file ?? []).find((candidate) => candidate.name === moduleRelative);
    if (descriptor === undefined) {
      throw new EnvironmentError(`в сборке модуля нет файла ${file}`);
    }
    return descriptor;
  }
}

/** Строка закрывающей скобки владельца (1-based): сообщение — путь 4.<i>, перечисление — 5.<i>. */
function ownerEndLine(
  descriptor: DescriptorFile,
  kind: 'message' | 'enum',
  ownerName: string,
): number | undefined {
  const prefix = kind === 'message' ? '4.' : '5.';
  const declarations =
    kind === 'message' ? descriptor.messageType ?? [] : descriptor.enumType ?? [];
  const index = declarations.findIndex((declaration) => declaration.name === ownerName);
  if (index === -1) return undefined;
  const span = spanOf(descriptor, `${prefix}${index}`);
  if (span === undefined) return undefined;
  return endLineOf(span) + 1;
}

/**
 * Последняя строка диапазона (0-based). Спан sourceCodeInfo четырёхэлементный
 * [строка, колонка, строкаКонца, колонкаКонца], но однострочный — трёхэлементный
 * [строка, колонка, колонкаКонца]: третий элемент тогда колонка, не строка.
 */
function endLineOf(span: readonly number[]): number {
  return span.length === 4 ? span[2] : span[0];
}

function spanOf(descriptor: DescriptorFile, path: string): number[] | undefined {
  const location = (descriptor.sourceCodeInfo?.location ?? []).find(
    (candidate) => (candidate.path ?? []).join('.') === path,
  );
  return location?.span;
}

function lastImportEndLine(descriptor: DescriptorFile): number | undefined {
  let endLine: number | undefined;
  for (const location of descriptor.sourceCodeInfo?.location ?? []) {
    const path = location.path ?? [];
    if (path[0] !== 3 || location.span === undefined) continue;
    const candidate = endLineOf(location.span) + 1;
    endLine = endLine === undefined ? candidate : Math.max(endLine, candidate);
  }
  return endLine;
}

function packageEndLine(descriptor: DescriptorFile): number | undefined {
  const span = spanOf(descriptor, '2');
  return span === undefined ? undefined : endLineOf(span) + 1;
}
