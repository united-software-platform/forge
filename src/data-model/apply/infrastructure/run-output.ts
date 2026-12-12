// Реализация порта RunOutput на потоках процесса команды: итоговые строки
// сценариев и поток Liquibase уходят в stdout и stderr.

import type { RunOutput } from '../application/contracts.ts';

export class ProcessRunOutput implements RunOutput {
  out(text: string): void {
    process.stdout.write(text);
  }

  err(text: string): void {
    process.stderr.write(text);
  }
}
