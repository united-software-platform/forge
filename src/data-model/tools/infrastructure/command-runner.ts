// Исполнитель команды Инструмента: запуск node с файлом команды процессом
// без оболочки, корень forge — каталог запуска, окружение — копия окружения
// сервера с добавками вызова. Значения уходят аргументами процесса — спец-
// символы не интерпретируются. Превышение предела ожидания и вывода 16 МиБ
// останавливают процесс и дают отказ; потоки собираются кусками и
// декодируются один раз — кусок может разрезать многобайтный символ UTF-8.

import { spawn } from 'node:child_process';
import { ToolResult } from '../domain/tool.ts';
import type { ToolCommand, ToolCommandRunner, ToolRunOutcome } from '../application/contracts.ts';

/** Предел вывода команды: stdout и stderr вместе — 16 МиБ. */
export const OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024;

export interface CommandRunnerOptions {
  /** Корень forge — каталог запуска команды. */
  readonly forgeRoot: string;
  /** Окружение сервера — копия с добавками уходит команде. */
  readonly env: NodeJS.ProcessEnv;
}

export class NodeToolCommandRunner implements ToolCommandRunner {
  private readonly options: CommandRunnerOptions;

  constructor(options: CommandRunnerOptions) {
    this.options = options;
  }

  run(command: ToolCommand, envAdditions: NodeJS.ProcessEnv): Promise<ToolRunOutcome> {
    const argv = [command.script, ...command.args];
    return new Promise<ToolRunOutcome>((resolveRun) => {
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outputBytes = 0;
      let exceeded: string | undefined;
      let settled = false;

      const child = spawn(process.execPath, argv, {
        cwd: this.options.forgeRoot,
        env: { ...this.options.env, ...envAdditions },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const collect = (chunk: Buffer): boolean => {
        outputBytes += chunk.byteLength;
        return outputBytes <= OUTPUT_LIMIT_BYTES;
      };

      child.stdout.on('data', (chunk: Buffer) => {
        if (collect(chunk)) {
          stdout.push(chunk);
        } else if (exceeded === undefined) {
          exceeded = `вывод команды превысил ${OUTPUT_LIMIT_BYTES} байт`;
          child.kill('SIGKILL');
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (collect(chunk)) {
          stderr.push(chunk);
        } else if (exceeded === undefined) {
          exceeded = `вывод команды превысил ${OUTPUT_LIMIT_BYTES} байт`;
          child.kill('SIGKILL');
        }
      });

      const timer = setTimeout(() => {
        if (exceeded === undefined) {
          exceeded = `команда превысила предел ожидания ${Math.round(command.timeoutMs / 1000)} с`;
        }
        child.kill('SIGKILL');
      }, command.timeoutMs);

      const finish = (exitCode: number): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (exceeded !== undefined) {
          resolveRun({ kind: 'refused', reason: exceeded });
          return;
        }
        resolveRun({
          kind: 'completed',
          result: new ToolResult({
            command: [`node`, ...argv].join(' '),
            exitCode,
            stdout: Buffer.concat(stdout).toString('utf8'),
            stderr: Buffer.concat(stderr).toString('utf8'),
          }),
        });
      };

      child.on('error', (error) => {
        if (exceeded === undefined) {
          exceeded = `не удалось запустить команду: ${error.message}`;
        }
        finish(-1);
      });
      child.on('close', (code) => finish(code ?? -1));
    });
  }
}
