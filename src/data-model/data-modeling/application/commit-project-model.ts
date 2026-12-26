// Сценарий «Commit Модели проекта» (решение 1 изменения project-model-commit):
// фиксирует запомненные правки дерева в файлах моделей рабочего каталога.
// Проверки до записи — buf.yaml, Сверка 1 модуля, правила формата дерева;
// запись планами из перечня изменений; Сверка 1 модуля после записи. Любой
// отказ возвращает файлы к прежнему виду и убирает созданные. Ответ —
// «Получить модели» (изменённые, новые, удалённые файлы с содержанием)
// и «Получить изменения» (перечень изменений дерева).

import type { ProjectModel, ProjectModelChange, Violation } from '../../index.ts';
import { validateProjectModel } from '../../index.ts';
import { plansOfProjectModelChanges } from '../domain/plan.ts';
import type { CommitWriter, WrittenFile } from '../domain/draft-writer.ts';
import type { DraftValidator, ProjectStateReader, Refusal } from './contracts.ts';

export interface CommitProjectModelInput {
  readonly projectModel: ProjectModel;
}

/** Файл proto в ответе commit: путь от корня модуля и содержание. */
export interface CommittedFile {
  readonly path: string;
  readonly content: string;
}

export interface CommitProjectModelCommitted {
  readonly status: 'committed';
  /** Дерево, считающее записанное состояние загруженным. */
  readonly projectModel: ProjectModel;
  /** «Получить модели»: изменённые файлы — путь и новое содержание. */
  readonly updated: readonly CommittedFile[];
  /** «Получить модели»: новые файлы — путь и содержание. */
  readonly created: readonly CommittedFile[];
  /** «Получить модели»: удалённые файлы — путь и прежнее содержание. */
  readonly deleted: readonly CommittedFile[];
  /** «Получить изменения»: перечень изменений дерева. */
  readonly changes: readonly ProjectModelChange[];
}

export type CommitProjectModelOutput =
  | CommitProjectModelCommitted
  | { readonly status: 'refused'; readonly refusals: readonly Refusal[] };

interface CommitPorts {
  readonly validator: DraftValidator;
  readonly writer: CommitWriter;
  readonly stateReader: ProjectStateReader;
}

export class CommitProjectModelUseCase {
  private readonly ports: CommitPorts;

  constructor(deps: CommitPorts) {
    this.ports = deps;
  }

  async execute(input: CommitProjectModelInput): Promise<CommitProjectModelOutput> {
    const tree = input.projectModel;

    // Модуль есть: без buf.yaml записи не будет.
    const state = await this.ports.stateReader.read();
    if (!state.hasBufYaml) {
      return refused(['в рабочем каталоге нет buf.yaml — модуля нет, commit не выполняется']);
    }

    // Дерево проходит правила формата — тем же кодом, что Сверка 1.
    const treeViolations = validateProjectModel(tree);
    if (treeViolations.length > 0) {
      return refusedOfViolations(treeViolations);
    }

    // Модуль до записи проходит Сверку 1: правки файлов после загрузки
    // видны до записи; файлы остаются при вызвавшем для разбора.
    const before = await this.ports.validator.check();
    if (before.kind === 'invalid') {
      return refusedOfViolations(before.violations);
    }
    if (before.kind === 'empty') {
      return refused(['модуль proto/ пуст — commit не выполняется']);
    }

    const changes = tree.changes();
    const plans = plansOfProjectModelChanges(tree, changes);

    let written: readonly WrittenFile[] = [];
    if (plans.length > 0) {
      written = await this.ports.writer.applyMany(plans);
      // После записи модуль обязан проходить Сверку 1 — иначе файлы
      // возвращаются к прежнему виду.
      const after = await this.ports.validator.check();
      if (after.kind !== 'valid') {
        await this.restore(written);
        if (after.kind === 'invalid') {
          return refusedOfViolations(after.violations);
        }
        return refused(['после записи модуль proto/ пуст — файлы возвращены к прежнему виду']);
      }
    }

    return {
      status: 'committed',
      projectModel: tree.asLoaded(),
      updated: committedFilesOf(written, (file) => file.previous !== undefined && file.current !== undefined),
      created: committedFilesOf(written, (file) => file.previous === undefined && file.current !== undefined),
      deleted: written
        .filter((file) => file.current === undefined)
        .map((file) => ({ path: file.path, content: file.previous ?? '' })),
      changes,
    };
  }

  /** Возвращает файлам прежнее содержание; созданные файлы удаляет. */
  private async restore(written: readonly WrittenFile[]): Promise<void> {
    await this.ports.writer.restore(
      written.map((file) => ({ path: file.path, ...(file.previous === undefined ? {} : { content: file.previous }) })),
    );
  }
}

function committedFilesOf(written: readonly WrittenFile[], keep: (file: WrittenFile) => boolean): readonly CommittedFile[] {
  return written.filter(keep).map((file) => ({ path: file.path, content: file.current ?? '' }));
}

function refused(refusals: readonly string[]): CommitProjectModelOutput {
  return { status: 'refused', refusals: refusals.map((message) => ({ message })) };
}

function refusedOfViolations(violations: readonly Violation[]): CommitProjectModelOutput {
  return {
    status: 'refused',
    refusals: violations.map((violation) => ({
      file: violation.file,
      line: violation.line,
      message: violation.message,
    })),
  };
}
