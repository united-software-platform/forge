// Сборка текста ответа стоп-знаку по решению вызвавшего (D7): первые слова —
// по тому, кто отвечает, затем действие, причина доработки и новая редакция
// Намерения; на стоп-знаке 3 — две строки сторон, отсутствующая формулировка
// уходит как «решения нет». Текст уходит процессу дословно, без пересказа;
// вердикт по формулировкам выводит LLM-агент стоп-знака, не сервер.
// Инварианты решений проверяет decisionProblem — ей пользуется агрегат.

import type { StopSignNumber, WorkOrderDecision } from './work-order.ts';

/** Формулировка стороны: пустая или отсутствующая — «решения нет». */
function side(formulation: string | undefined): string {
  const trimmed = formulation?.trim();
  return trimmed === undefined || trimmed === '' ? 'решения нет' : trimmed;
}

/** Проверка решения по номеру стоп-знака; undefined — решение допустимо. */
export function decisionProblem(decision: WorkOrderDecision, stopSign: StopSignNumber): string | undefined {
  if (stopSign === 3) {
    if (decision.decider !== 'human') {
      return 'на стоп-знаке 3 решают люди: LLM-агент отвечать не может';
    }
    if (decision.action !== undefined) {
      return 'на стоп-знаке 3 действие не задаётся — передаются формулировки сторон';
    }
    return undefined;
  }
  if (decision.business !== undefined || decision.development !== undefined) {
    return 'формулировки сторон передаются только на стоп-знаке 3';
  }
  if (decision.action === undefined) {
    return 'решение без действия: продолжить, доработать или прекратить';
  }
  if (decision.action === 'rework' && (decision.reason ?? '').trim() === '') {
    return '«доработать» требует причину — что изменить в черновике';
  }
  if (decision.intent !== undefined && decision.intent.trim() !== '' && stopSign !== 1) {
    return 'Намерение в новой редакции передаётся только на стоп-знаке 1';
  }
  return undefined;
}

/** Текст ответа процессу — собирается по таблице D7 и уходит дословно. */
export function decisionAnswer(decision: WorkOrderDecision, stopSign: StopSignNumber): string {
  const head = decision.decider === 'human' ? 'отвечает человек' : 'отвечает агент';
  if (stopSign === 3) {
    return [`${head}:`, `Бизнес: ${side(decision.business)}`, `Разработка: ${side(decision.development)}`].join('\n');
  }
  if (decision.action === 'continue') {
    return `${head}: продолжить`;
  }
  if (decision.action === 'stop') {
    return `${head}: прекратить`;
  }
  const reason = (decision.reason ?? '').trim();
  let answer = `${head}: доработать. Что изменить: ${reason}`;
  const intent = decision.intent?.trim();
  if (stopSign === 1 && intent !== undefined && intent !== '') {
    answer += `. Намерение в новой редакции: ${intent}`;
  }
  return answer;
}
