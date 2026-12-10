// Сигнал решения — обмен с Инструментом ожидания решения файлом
// decisions/<qid>.json (D6..D7): ответ пишется через временный файл
// и переименование; команда ожидания оставляет маркер с pid; «процесс
// забрал решение» — строка escalation-resolved в журнале запуска.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DecisionSignal } from '../../application/contracts.ts';
import { runDirPath } from './store.ts';
import { translateJournalLine } from '../stream-translator.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FileDecisionSignal implements DecisionSignal {
  private readonly workOrdersDir: string;
  /** Пауза опроса журнала и файла ответа. */
  readonly pollIntervalMs = 500;

  constructor(workOrdersDir: string) {
    this.workOrdersDir = workOrdersDir;
  }

  private decisionsDir(workOrderId: string, runNumber: number): string {
    return join(runDirPath(this.workOrdersDir, workOrderId, runNumber), 'decisions');
  }

  private answerPath(workOrderId: string, runNumber: number, questionId: string): string {
    return join(this.decisionsDir(workOrderId, runNumber), `${questionId}.json`);
  }

  async submit(workOrderId: string, runNumber: number, questionId: string, answer: string): Promise<void> {
    const target = this.answerPath(workOrderId, runNumber, questionId);
    await mkdir(join(target, '..'), { recursive: true });
    const temporary = `${target}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(
      temporary,
      `${JSON.stringify({ questionId, answer, submittedAt: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    );
    await rename(temporary, target);
  }

  /** Процесс забрал решение — в журнале появилась строка разрешения вопроса. */
  async awaitTaken(workOrderId: string, runNumber: number, questionId: string, limitMs: number): Promise<boolean> {
    const deadline = Date.now() + limitMs;
    for (;;) {
      if (await this.resolvedIn(workOrderId, runNumber, questionId)) {
        return true;
      }
      if (Date.now() >= deadline) {
        return false;
      }
      await delay(this.pollIntervalMs);
    }
  }

  async sessionWaiting(workOrderId: string, runNumber: number, questionId: string): Promise<boolean> {
    const marker = join(this.decisionsDir(workOrderId, runNumber), `${questionId}.waiting`);
    return readFile(marker, 'utf8')
      .then(() => true)
      .catch(() => false);
  }

  /** Убирает маркер ожидания — вопрос закрыт. */
  async clearWaiting(workOrderId: string, runNumber: number, questionId: string): Promise<void> {
    await rm(join(this.decisionsDir(workOrderId, runNumber), `${questionId}.waiting`), { force: true });
  }

  private async resolvedIn(workOrderId: string, runNumber: number, questionId: string): Promise<boolean> {
    const journalPath = join(runDirPath(this.workOrdersDir, workOrderId, runNumber), 'stream.ndjson');
    const text = await readFile(journalPath, 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      const translated = translateJournalLine(line, { runId: null, sessionId: null });
      if (translated.event?.type === 'question-resolved' && translated.event.questionId === questionId) {
        return true;
      }
    }
    return false;
  }
}
