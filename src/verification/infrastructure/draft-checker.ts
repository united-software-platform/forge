// Реализация портов Сверки 1: чтение модуля — proto-файлы каталога;
// компиляция — buf lint и buf build с разбором дескрипторов через вход
// контекста-владельца; правила — правила формата владельца с префиксом
// proto/ у нарушений: файл правила относительно модуля, называем относительно
// проекта. Отказ buf без позиции — ошибка окружения.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { listProtoFiles, parseBufImage } from '../../data-model/index.ts';
import { buildModel } from '../../data-model/index.ts';
import type { DomainModel, ModelSource } from '../../data-model/index.ts';
import { EnvironmentError, BufRunner, type BufDiagnostic } from '../../shared/index.ts';
import type {
  DraftCompilation,
  DraftCompiler,
  DraftModuleReader,
  DraftRules,
} from '../application/contracts.ts';
import type { Violation } from '../../data-model/index.ts';

/** Чтение модуля черновика: пуст — proto-файлов в каталоге нет. */
export class FsDraftModuleReader implements DraftModuleReader {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async isEmpty(): Promise<boolean> {
    const protoDir = join(this.projectDir, 'proto');
    if (!existsSync(protoDir)) {
      return true;
    }
    return (await listProtoFiles(protoDir)).length === 0;
  }
}

/** Компиляция черновика: buf lint, затем сборка дескрипторов. */
export class BufDraftCompiler implements DraftCompiler {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async compile(): Promise<DraftCompilation> {
    const buf = new BufRunner(this.projectDir);

    const lint = await buf.lint();
    if (lint.kind === 'diagnostics') {
      return { kind: 'invalid', violations: lint.diagnostics.map(toViolation) };
    }
    if (lint.kind === 'failure') {
      throw new EnvironmentError(lint.message);
    }

    const build = await buf.build();
    if (build.kind === 'diagnostics') {
      return { kind: 'invalid', violations: build.diagnostics.map(toViolation) };
    }
    if (build.kind === 'failure') {
      throw new EnvironmentError(build.message);
    }

    return { kind: 'compiled', source: parseBufImage(build.stdout, this.projectDir) };
  }
}

/** Правила формата владельца: модель из источника, нарушения — с префиксом proto/. */
export class OwnerDraftRules implements DraftRules {
  check(source: ModelSource): { readonly model: DomainModel; readonly violations: readonly Violation[] } {
    const { model, violations } = buildModel(source);
    const prefixed = violations.map((violation) => ({
      ...violation,
      file: `proto/${violation.file}`,
    }));
    return { model, violations: prefixed };
  }
}

function toViolation(diagnostic: BufDiagnostic): Violation {
  return { file: diagnostic.file, line: diagnostic.line, message: diagnostic.message };
}
