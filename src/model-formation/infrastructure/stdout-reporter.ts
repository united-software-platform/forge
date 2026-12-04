// Вывод результата команды: выполнено — строки в stdout; отказ — причины
// в stderr, нарушения вида «файл:строка: сообщение», как у остальных
// Инструментов forge (D8).

import type { CommandOutput, Refusal, Reporter } from '../application/contracts.ts';

export class StdoutReporter implements Reporter {
  async report(output: CommandOutput): Promise<void> {
    if (output.status === 'ok') {
      for (const message of output.messages) {
        console.log(message);
      }
      return;
    }
    for (const refusal of output.refusals) {
      process.stderr.write(`${formatRefusal(refusal)}\n`);
    }
  }
}

function formatRefusal(refusal: Refusal): string {
  if (refusal.file !== undefined && refusal.line !== undefined && refusal.line > 0) {
    return `${refusal.file}:${refusal.line}: ${refusal.message}`;
  }
  return refusal.message;
}
