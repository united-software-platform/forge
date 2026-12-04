// Сверка 1 — валидация черновика одной сборкой (D4): пустой модуль — сообщение;
// buf lint; buf build с дескрипторами — той же сборкой заполняются модель
// и источник; правила Домена — общий код src/data-model. Диагностика с позицией —
// нарушение с файлом и строкой; отказ buf без позиции — ошибка окружения.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildModel } from '../../data-model/domain/rules.ts';
import { listProtoFiles, parseBufImage } from '../../data-model/infrastructure/buf-model-reader.ts';
import { EnvironmentError } from '../../data-model/application/errors.ts';
import type { DraftCheckResult, DraftValidator } from '../application/contracts.ts';
import type { Violation } from '../../data-model/domain/violation.ts';
import { BufRunner, type BufDiagnostic } from './buf.ts';

export class BufDraftValidator implements DraftValidator {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async check(): Promise<DraftCheckResult> {
    const protoDir = join(this.projectDir, 'proto');
    if (!existsSync(protoDir) || (await listProtoFiles(protoDir)).length === 0) {
      return { kind: 'empty' };
    }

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

    const source = parseBufImage(build.stdout, this.projectDir);
    const { model, violations } = buildModel(source);
    if (violations.length > 0) {
      // Файл правила Домена — относительно модуля; называем относительно проекта.
      const prefixed = violations.map((violation) => ({
        ...violation,
        file: `proto/${violation.file}`,
      }));
      return { kind: 'invalid', violations: prefixed };
    }
    return { kind: 'valid', model, source };
  }
}

function toViolation(diagnostic: BufDiagnostic): Violation {
  return { file: diagnostic.file, line: diagnostic.line, message: diagnostic.message };
}
