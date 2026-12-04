// Вызовы buf — lint, build и format — с разбором диагностик: строка вида
// «путь:строка:колонка: сообщение» становится нарушением с файлом и строкой,
// отказ без позиции (Failure: …) — ошибкой окружения (D4).

import { spawn } from 'node:child_process';
import { EnvironmentError } from '../../data-model/application/errors.ts';

export interface BufDiagnostic {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export type BufRun =
  | { readonly kind: 'ok'; readonly stdout: string }
  | { readonly kind: 'diagnostics'; readonly diagnostics: readonly BufDiagnostic[] }
  | { readonly kind: 'failure'; readonly message: string };

const POSITION_LINE = /^([^:\s]+):(\d+):\d+: ?(.+)$/;

export class BufRunner {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  lint(): Promise<BufRun> {
    return this.run(['lint']);
  }

  /** Сборка модуля: stdout — образ дескрипторов в JSON. */
  build(): Promise<BufRun> {
    return this.run(['build', '-o', '-#format=json']);
  }

  /** Приводит один файл модуля к каноническому виду, переписывая его. */
  format(file: string): Promise<BufRun> {
    return this.run(['format', '-w', '--path', file]);
  }

  private run(args: readonly string[]): Promise<BufRun> {
    return new Promise<BufRun>((resolve, reject) => {
      const child = spawn('buf', args, { cwd: this.projectDir });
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
          resolve({ kind: 'ok', stdout });
          return;
        }
        const diagnostics = parseDiagnostics(stdout).concat(parseDiagnostics(stderr));
        if (diagnostics.length > 0) {
          resolve({ kind: 'diagnostics', diagnostics });
          return;
        }
        const message = firstLine(stderr) ?? firstLine(stdout) ?? `buf ${args[0]} завершился кодом ${code}`;
        resolve({ kind: 'failure', message });
      });
    });
  }
}

function parseDiagnostics(text: string): BufDiagnostic[] {
  const diagnostics: BufDiagnostic[] = [];
  for (const line of text.split('\n')) {
    const match = POSITION_LINE.exec(line.trim());
    if (match === null) continue;
    diagnostics.push({ file: match[1], line: Number(match[2]), message: match[3] });
  }
  return diagnostics;
}

function firstLine(text: string): string | undefined {
  const line = text.split('\n').find((candidate) => candidate.trim() !== '');
  return line === undefined ? undefined : line.trim();
}
