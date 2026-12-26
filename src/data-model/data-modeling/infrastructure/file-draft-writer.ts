// Запись черновика по дескрипторам (D6): изменённый файл приводится
// к каноническому виду buf format до правки и после неё; позиции владельца
// и импортов берутся из свежей сборки; Атрибут и значение — строкой перед
// закрывающей скобкой владельца, Сущность и перечисление — блоком в конец файла.
// Запись commit — applyMany: планы группируются по файлу и идут подряд,
// позиции каждой правки — по дескрипторам, прочитанным после предыдущей;
// удаления снимают объявление с комментарием над ним, изменение Атрибута
// меняет в строке поля только тип и optional; импорты Timestamp и Date
// добавляются и удаляются по остатку полей этих типов; файл модели создаётся
// с заголовком пакета, файлы пакета удаляемой модели удаляются с опустевшими
// каталогами. Создание модуля новой модели и удаление созданного делегированы
// ScaffoldWriter.

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { EnvironmentError, BufRunner } from '../../shared/index.ts';
import type { AttributeType } from '../../index.ts';
import type {
  CommitWriter,
  ModelDraftWriter,
  ModuleScaffold,
  PreviousFileContent,
  WrittenFile,
} from '../domain/draft-writer.ts';
import type { CommitEditPlan, CommitFilePlan, CreateModelFilePlan, EditPlan } from '../domain/plan.ts';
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
  removeImportLine,
  removeLines,
  replaceFieldLine,
} from './proto-file-editor.ts';
import { ScaffoldWriter } from './scaffold-writer.ts';

const TIMESTAMP_IMPORT = 'google/protobuf/timestamp.proto';
const DATE_IMPORT = 'google/type/date.proto';

/** Части дескриптора файла, нужные записи: имена и типы объявлений,
 *  позиции sourceCodeInfo и зависимости. */
interface DescriptorLocation {
  path?: number[];
  span?: number[];
}

interface DescriptorField {
  name?: string;
  typeName?: string;
}

interface DescriptorMessage {
  name?: string;
  field?: DescriptorField[];
}

interface DescriptorEnum {
  name?: string;
  value?: { name?: string }[];
}

interface DescriptorFile {
  name?: string;
  messageType?: DescriptorMessage[];
  enumType?: DescriptorEnum[];
  dependency?: string[];
  sourceCodeInfo?: { location?: DescriptorLocation[] };
}

export class FileModelDraftWriter implements ModelDraftWriter, CommitWriter {
  private readonly projectDir: string;
  private readonly buf: BufRunner;
  private readonly scaffold: ScaffoldWriter;

  constructor(projectDir: string, scaffold?: ScaffoldWriter) {
    this.projectDir = projectDir;
    this.buf = new BufRunner(projectDir);
    this.scaffold = scaffold ?? new ScaffoldWriter(projectDir);
  }

  async apply(plan: EditPlan): Promise<readonly PreviousFileContent[]> {
    const written = await this.applyMany([plan]);
    return written.map((file) => ({
      path: file.path,
      ...(file.previous === undefined ? {} : { content: file.previous }),
    }));
  }

  async applyMany(plans: readonly CommitEditPlan[]): Promise<readonly WrittenFile[]> {
    const written: WrittenFile[] = [];
    const fileOrder: string[] = [];
    const plansByFile = new Map<string, CommitFilePlan[]>();
    for (const plan of plans) {
      if (plan.kind === 'remove-model-file') {
        // Файлы пакета модели удаляются целиком — с опустевшими каталогами.
        for (const file of plan.files) {
          const content = await readFile(join(this.projectDir, file), 'utf8').catch((): undefined => undefined);
          written.push({ path: file, ...(content === undefined ? {} : { previous: content }) });
        }
        await this.scaffold.removeCreated(plan.files);
        continue;
      }
      const list = plansByFile.get(plan.file) ?? [];
      list.push(plan);
      plansByFile.set(plan.file, list);
      if (!fileOrder.includes(plan.file)) {
        fileOrder.push(plan.file);
      }
    }
    for (const file of fileOrder) {
      written.push(...(await this.applyFilePlans(file, plansByFile.get(file) ?? [])));
    }
    return written;
  }

  async restore(files: readonly PreviousFileContent[]): Promise<void> {
    for (const file of files) {
      const filePath = join(this.projectDir, file.path);
      if (file.content === undefined) {
        await rm(filePath, { force: true });
      } else {
        // Каталог мог быть снят удалением файла пакета — восстанавливается.
        await mkdir(dirname(filePath), { recursive: true });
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

  /** Правки одного файла подряд: создание файла модели, канонический вид,
   *  правки по свежим дескрипторам, канонический вид. */
  private async applyFilePlans(file: string, plans: readonly CommitFilePlan[]): Promise<readonly WrittenFile[]> {
    const filePath = join(this.projectDir, file);
    const existed = existsSync(filePath);
    const previous = existed ? await readFile(filePath, 'utf8') : undefined;

    for (const plan of plans) {
      if (plan.kind === 'create-model-file') {
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, this.modelFileContent(plan), 'utf8');
        break;
      }
      if ((plan.kind === 'add-entity' || plan.kind === 'add-enum') && plan.createFile) {
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, modelFileHeader(plan.packageName ?? ''), 'utf8');
        break;
      }
    }

    await this.formatOrFail(file);

    for (const plan of plans) {
      if (plan.kind === 'create-model-file') {
        continue; // файл модели записан целиком до правок
      }
      const descriptor = await this.descriptorOf(file);
      let content = await readFile(filePath, 'utf8');
      content = this.applyPlanToContent(plan, descriptor, content);
      await writeFile(filePath, content, 'utf8');
    }

    await this.formatOrFail(file);
    const current = await readFile(filePath, 'utf8');
    return [{ path: file, ...(previous === undefined ? {} : { previous }), current }];
  }

  /** Одна правка файла: текстовое изменение по позициям дескриптора. */
  private applyPlanToContent(
    plan: Exclude<CommitFilePlan, CreateModelFilePlan>,
    descriptor: DescriptorFile,
    content: string,
  ): string {
    switch (plan.kind) {
      case 'add-attribute': {
        const endLine = ownerEndLine(descriptor, 'message', plan.entityName);
        if (endLine === undefined) {
          throw new EnvironmentError(`в ${plan.file} не найдено сообщение ${plan.entityName}`);
        }
        let edited = insertLinesBefore(content, endLine, [
          attributeFieldLine(plan.attributeType, plan.attributeName, plan.number, plan.optional),
        ]);
        edited = this.ensureImport(edited, descriptor, plan.attributeType);
        return edited;
      }
      case 'add-enum-value': {
        const endLine = ownerEndLine(descriptor, 'enum', plan.enumName);
        if (endLine === undefined) {
          throw new EnvironmentError(`в ${plan.file} не найдено перечисление ${plan.enumName}`);
        }
        return insertLinesBefore(content, endLine, [
          enumValueLine({ name: plan.valueName, number: plan.number }),
        ]);
      }
      case 'add-entity':
        return appendDeclaration(content, entityDeclarationLines(plan.entityName));
      case 'add-enum':
        return appendDeclaration(content, enumDeclarationLines(plan.enumName, plan.values));
      case 'change-attribute': {
        const line = fieldLineOf(descriptor, plan.file, plan.entityName, plan.attributeName);
        const oldTypeName = fieldTypeNameOf(descriptor, plan.entityName, plan.attributeName);
        let edited = replaceFieldLine(content, line, plan.attributeType, plan.optional);
        edited = this.ensureImport(edited, descriptor, plan.attributeType);
        // Прежний тип Timestamp или Date ушёл — импорт удаляется, когда полей
        // этого типа в файле не осталось.
        const oldImport = importPathOfTypeName(oldTypeName);
        const newImport = protoFieldTypeOf(plan.attributeType).importPath;
        if (oldImport !== undefined && oldImport !== newImport) {
          edited = this.removeUnusedImport(edited, descriptor, oldImport, plan.entityName, plan.attributeName);
        }
        return edited;
      }
      case 'remove-entity': {
        const ranges = [messageRangeOf(descriptor, plan.file, plan.entityName), messageRangeOf(descriptor, plan.file, `${plan.entityName}Id`)]
          .filter((range): range is { readonly start: number; readonly end: number } => range !== undefined)
          .sort((a, b) => b.start - a.start);
        if (ranges.length === 0) {
          throw new EnvironmentError(`в ${plan.file} не найдено сообщение ${plan.entityName}`);
        }
        let edited = content;
        for (const range of ranges) {
          edited = removeLines(edited, range.start, range.end);
        }
        for (const importPath of [TIMESTAMP_IMPORT, DATE_IMPORT]) {
          edited = this.removeUnusedImportOfMessages(edited, descriptor, importPath, [plan.entityName, `${plan.entityName}Id`]);
        }
        return edited;
      }
      case 'remove-attribute': {
        const range = fieldRangeOf(descriptor, plan.file, plan.entityName, plan.attributeName);
        let edited = removeLines(content, range.start, range.end);
        const oldTypeName = fieldTypeNameOf(descriptor, plan.entityName, plan.attributeName);
        const oldImport = importPathOfTypeName(oldTypeName);
        if (oldImport !== undefined) {
          edited = this.removeUnusedImport(edited, descriptor, oldImport, plan.entityName, plan.attributeName);
        }
        return edited;
      }
      case 'remove-enum': {
        const range = enumRangeOf(descriptor, plan.file, plan.enumName);
        return removeLines(content, range.start, range.end);
      }
      default: {
        const range = enumValueRangeOf(descriptor, plan.file, plan.enumName, plan.valueName);
        return removeLines(content, range.start, range.end);
      }
    }
  }

  /** Добавляет импорт типа, когда он нужен и его нет в файле. */
  private ensureImport(content: string, descriptor: DescriptorFile, attributeType: AttributeType): string {
    const { importPath } = protoFieldTypeOf(attributeType);
    if (importPath === undefined || (descriptor.dependency ?? []).includes(importPath)) {
      return content;
    }
    return insertImport(content, importPath, lastImportEndLine(descriptor), packageEndLine(descriptor));
  }

  /** Импорт Timestamp или Date удаляется, когда поля этого типа в файле
   *  не осталось; skipField — поле, которое правка увела с типа. */
  private removeUnusedImport(
    content: string,
    descriptor: DescriptorFile,
    importPath: string,
    skipEntity: string,
    skipField: string,
  ): string {
    const typeName = typeNameOfImport(importPath);
    if (typeName === undefined || !(descriptor.dependency ?? []).includes(importPath)) {
      return content;
    }
    if (countTypeUsage(descriptor, typeName, (messageName, fieldName) => messageName === skipEntity && fieldName === skipField) > 0) {
      return content;
    }
    return removeImportLine(content, importPath);
  }

  /** То же для удаляемых сообщений целиком. */
  private removeUnusedImportOfMessages(
    content: string,
    descriptor: DescriptorFile,
    importPath: string,
    removedMessages: readonly string[],
  ): string {
    const typeName = typeNameOfImport(importPath);
    if (typeName === undefined || !(descriptor.dependency ?? []).includes(importPath)) {
      return content;
    }
    if (countTypeUsage(descriptor, typeName, (messageName) => removedMessages.includes(messageName)) > 0) {
      return content;
    }
    return removeImportLine(content, importPath);
  }

  /** Содержание создаваемого файла модели: заголовок, импорты, объявления. */
  private modelFileContent(plan: CreateModelFilePlan): string {
    const importPaths = new Set<string>();
    for (const entity of plan.entities) {
      for (const attribute of entity.attributes) {
        const { importPath } = protoFieldTypeOf(attribute.type);
        if (importPath !== undefined) {
          importPaths.add(importPath);
        }
      }
    }
    const parts: string[] = ['syntax = "proto3";', '', `package ${plan.packageName};`];
    const imports = [...importPaths].sort();
    if (imports.length > 0) {
      parts.push('', ...imports.map((importPath) => `import "${importPath}";`));
    }
    for (const entity of plan.entities) {
      parts.push('', `message ${entity.name}Id {`, '  string value = 1;', '}');
      parts.push(
        '',
        `message ${entity.name} {`,
        ...entity.attributes.map((attribute) => attributeFieldLine(attribute.type, attribute.name, attribute.number, attribute.optional)),
        '}',
      );
    }
    for (const en of plan.enums) {
      parts.push('', `enum ${en.name} {`, ...en.values.map((value) => enumValueLine(value)), '}');
    }
    return `${parts.join('\n')}\n`;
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

/** Диапазон строк сообщения (1-based, включительно). */
function messageRangeOf(descriptor: DescriptorFile, file: string, name: string): { readonly start: number; readonly end: number } | undefined {
  const index = (descriptor.messageType ?? []).findIndex((message) => message.name === name);
  if (index === -1) return undefined;
  const span = spanOf(descriptor, `4.${index}`);
  if (span === undefined) {
    throw new EnvironmentError(`в ${file} нет позиций сообщения ${name}`);
  }
  return { start: span[0] + 1, end: endLineOf(span) + 1 };
}

/** Диапазон строк поля (1-based, включительно). */
function fieldRangeOf(descriptor: DescriptorFile, file: string, entityName: string, attributeName: string): { readonly start: number; readonly end: number } {
  const messageIndex = (descriptor.messageType ?? []).findIndex((message) => message.name === entityName);
  const message = descriptor.messageType?.[messageIndex];
  const fieldIndex = (message?.field ?? []).findIndex((field) => field.name === attributeName);
  if (messageIndex === -1 || fieldIndex === -1) {
    throw new EnvironmentError(`в ${file} не найдено поле ${entityName}.${attributeName}`);
  }
  const span = spanOf(descriptor, `4.${messageIndex}.2.${fieldIndex}`);
  if (span === undefined) {
    throw new EnvironmentError(`в ${file} нет позиций поля ${entityName}.${attributeName}`);
  }
  return { start: span[0] + 1, end: endLineOf(span) + 1 };
}

/** Строка поля (1-based). */
function fieldLineOf(descriptor: DescriptorFile, file: string, entityName: string, attributeName: string): number {
  return fieldRangeOf(descriptor, file, entityName, attributeName).start;
}

/** Полное имя типа поля. */
function fieldTypeNameOf(descriptor: DescriptorFile, entityName: string, attributeName: string): string | undefined {
  const message = (descriptor.messageType ?? []).find((candidate) => candidate.name === entityName);
  return (message?.field ?? []).find((field) => field.name === attributeName)?.typeName;
}

/** Диапазон строк перечисления (1-based, включительно). */
function enumRangeOf(descriptor: DescriptorFile, file: string, enumName: string): { readonly start: number; readonly end: number } {
  const index = (descriptor.enumType ?? []).findIndex((en) => en.name === enumName);
  if (index === -1) {
    throw new EnvironmentError(`в ${file} не найдено перечисление ${enumName}`);
  }
  const span = spanOf(descriptor, `5.${index}`);
  if (span === undefined) {
    throw new EnvironmentError(`в ${file} нет позиций перечисления ${enumName}`);
  }
  return { start: span[0] + 1, end: endLineOf(span) + 1 };
}

/** Диапазон строк значения перечисления (1-based, включительно). */
function enumValueRangeOf(descriptor: DescriptorFile, file: string, enumName: string, valueName: string): { readonly start: number; readonly end: number } {
  const enumIndex = (descriptor.enumType ?? []).findIndex((en) => en.name === enumName);
  const en = descriptor.enumType?.[enumIndex];
  const valueIndex = (en?.value ?? []).findIndex((value) => value.name === valueName);
  if (enumIndex === -1 || valueIndex === -1) {
    throw new EnvironmentError(`в ${file} не найдено значение ${enumName}.${valueName}`);
  }
  const span = spanOf(descriptor, `5.${enumIndex}.2.${valueIndex}`);
  if (span === undefined) {
    throw new EnvironmentError(`в ${file} нет позиций значения ${enumName}.${valueName}`);
  }
  return { start: span[0] + 1, end: endLineOf(span) + 1 };
}

/** Импорт по полному имени типа сообщения. */
function importPathOfTypeName(typeName: string | undefined): string | undefined {
  if (typeName === '.google.protobuf.Timestamp') return TIMESTAMP_IMPORT;
  if (typeName === '.google.type.Date') return DATE_IMPORT;
  return undefined;
}

/** Полное имя типа по пути импорта. */
function typeNameOfImport(importPath: string): string | undefined {
  if (importPath === TIMESTAMP_IMPORT) return '.google.protobuf.Timestamp';
  if (importPath === DATE_IMPORT) return '.google.type.Date';
  return undefined;
}

/** Сколько полей файла пользуются типом; skip — поле или сообщение,
 *  которые правка уводит с типа. */
function countTypeUsage(
  descriptor: DescriptorFile,
  typeName: string,
  skip: (messageName: string, fieldName: string) => boolean,
): number {
  let count = 0;
  for (const message of descriptor.messageType ?? []) {
    for (const field of message.field ?? []) {
      if (field.typeName === typeName && !skip(message.name ?? '', field.name ?? '')) {
        count += 1;
      }
    }
  }
  return count;
}
