// Инструмент ожидания решения (D6..D7): команда, которой головной LLM-агент
// сеанса ждёт ответ вызвавшего. Оставляет маркер с pid, ждёт появления
// файла ответа до предела и печатает ответ ровно. Коды: 0 — ответ получен;
// 1 — время истекло (запустить снова) или вопрос закрыт; 2 — Наряд не найден
// или аргументы не разобраны.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FileWorkOrderStore, runDirPath } from './store.ts';
import { translateJournalLine } from '../stream-translator.ts';

/** Потолок ожидания — ниже потолка команды харнеса (D6). */
export const DECISION_AWAIT_DEFAULT_SECONDS = 540;

export interface DecisionAwaitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Вопрос уже закрыт: в журнале есть разрешение с этим идентификатором. */
async function questionResolved(workOrdersDir: string, workOrderId: string, runNumber: number, questionId: string): Promise<boolean> {
  const journalPath = join(runDirPath(workOrdersDir, workOrderId, runNumber), 'stream.ndjson');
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

export async function awaitDecision(options: {
  readonly workOrdersDir: string;
  readonly workOrderId: string;
  readonly questionId: string;
  readonly timeoutSeconds: number;
}): Promise<DecisionAwaitResult> {
  const store = new FileWorkOrderStore(options.workOrdersDir);
  const record = await store.load(options.workOrderId);
  if (record === undefined) {
    return { code: 2, stdout: '', stderr: `Наряда нет: ${options.workOrderId}\n` };
  }
  const decisionsDir = join(runDirPath(options.workOrdersDir, options.workOrderId, record.runNumber), 'decisions');
  const answerPath = join(decisionsDir, `${options.questionId}.json`);
  const markerPath = join(decisionsDir, `${options.questionId}.waiting`);

  if (await questionResolved(options.workOrdersDir, options.workOrderId, record.runNumber, options.questionId)) {
    return { code: 1, stdout: '', stderr: 'вопрос уже закрыт — ответ не нужен\n' };
  }

  // Маркер ожидания с pid: по нему состояние показывает, ждёт ли сеанс ответ.
  await mkdir(decisionsDir, { recursive: true });
  await writeFile(markerPath, `${process.pid}\n`, 'utf8');

  const printAnswer = async (): Promise<DecisionAwaitResult> => {
    const parsed = JSON.parse(await readFile(answerPath, 'utf8')) as { readonly answer?: unknown };
    await rm(markerPath, { force: true });
    return typeof parsed.answer === 'string'
      ? { code: 0, stdout: `${parsed.answer}\n`, stderr: '' }
      : { code: 1, stdout: '', stderr: 'файл ответа без ответа — передайте решение снова\n' };
  };

  const deadline = Date.now() + options.timeoutSeconds * 1000;
  for (;;) {
    const answer = await readFile(answerPath, 'utf8').catch(() => undefined);
    if (answer !== undefined) {
      return printAnswer();
    }
    if (await questionResolved(options.workOrdersDir, options.workOrderId, record.runNumber, options.questionId)) {
      await rm(markerPath, { force: true });
      return { code: 1, stdout: '', stderr: 'вопрос уже закрыт — ответ не нужен\n' };
    }
    if (Date.now() >= deadline) {
      await rm(markerPath, { force: true });
      return {
        code: 1,
        stdout: '',
        stderr: 'время ожидания истекло — запустите команду снова: вопрос остаётся открытым\n',
      };
    }
    await delay(200);
  }
}
