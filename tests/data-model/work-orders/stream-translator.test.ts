// Задача 5.2 (work-order-mcp): переводчик строк журнала — события по таблице
// D4, строки чужого запуска пропускаются, неизвестный тип пропущен и посчитан,
// нераспознанное первое предложение conclusion даёт неопределённый исход,
// фикстуры не содержат секретов. Задачи 2.1–2.2 (work-order-remote-parity):
// три класса строк по таблице D18 — переводимые, известные-пропускаемые
// и нераспознанные; фикстуры узлов, известных событий и находки из журналов
// реальных нарядов.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { translateJournalLine } from '../../../src/data-model/work-orders/infrastructure/stream-translator.ts';
import type { TranslationContext } from '../../../src/data-model/work-orders/infrastructure/stream-translator.ts';

const fixtures = join(import.meta.dirname, 'fixtures');

async function fixtureLines(name: string): Promise<string[]> {
  return (await readFile(join(fixtures, name), 'utf8')).trim().split('\n');
}

/** Контекст по фикстуре хода: идентификаторы запуска и сеанса — из строк. */
async function fixtureContext(): Promise<Required<TranslationContext>> {
  const lines = await fixtureLines('run-progress.ndjson');
  const launched = lines
    .map((line) => JSON.parse(line) as { payload?: { runId?: string } })
    .find((parsed) => parsed.payload?.runId !== undefined);
  const terminal = (await fixtureLines('notifications.ndjson')).map(
    (line) => JSON.parse(line) as { type?: string; sessionId?: string },
  );
  const turn = terminal.find((parsed) => parsed.type === 'turn.started');
  return {
    runId: launched?.payload?.runId ?? null,
    sessionId: turn?.sessionId ?? null,
  };
}

test('ход процесса: события по таблице D4', async () => {
  const context = await fixtureContext();
  const lines = await fixtureLines('run-progress.ndjson');
  const events = lines.map((line) => translateJournalLine(line, context).event);
  const types = events.map((event) => event?.type);

  assert.ok(types.includes('run-launched'), 'run-launched');
  const launched = events.find((event) => event?.type === 'run-launched');
  assert.equal(launched?.type === 'run-launched' ? launched.runId : null, context.runId);
  assert.ok(launched?.type === 'run-launched' ? launched.stages.length > 0 : false, 'имена этапов');

  assert.ok(types.includes('stage-entered'), 'phase-entered → StageEntered');
  assert.ok(types.includes('run-logged'), 'log → RunLogged');
  assert.ok(types.includes('stage-reported'), 'report → StageReported');
  const reported = events.find((event) => event?.type === 'stage-reported');
  if (reported?.type === 'stage-reported') {
    assert.equal(typeof reported.attempt, 'number');
    assert.equal(typeof reported.stage, 'string');
    assert.equal(typeof reported.result, 'string');
  } else {
    assert.fail('нет события stage-reported');
  }

  assert.ok(types.includes('question-raised'), 'escalation-raised → QuestionRaised');
  const raised = events.find((event) => event?.type === 'question-raised');
  if (raised?.type === 'question-raised') {
    assert.match(raised.questionId, /^dwfq-/);
    assert.equal(raised.stopSign, 1); // actorName «Стоп-знак 1» из пробы
    assert.ok(raised.question.length > 0);
    assert.ok(raised.report.length > 0);
  } else {
    assert.fail('нет события question-raised');
  }

  assert.ok(types.includes('question-resolved'), 'escalation-resolved → QuestionResolved');
});

test('строки чужого запуска пропускаются — без события и без счёта', async () => {
  const context = await fixtureContext();
  const lines = await fixtureLines('run-progress.ndjson');
  const foreign = lines.find((line) => line.includes('dwfrun-foreign-run-0000'));
  assert.ok(foreign !== undefined, 'в фикстуре есть строка чужого запуска');
  const translated = translateJournalLine(foreign, context);
  assert.equal(translated.event, undefined);
  assert.equal(translated.unrecognized, undefined);
});

test('уведомления: пробуждающие пропускаются, итог переводится', async () => {
  const context = await fixtureContext();
  const lines = await fixtureLines('notifications.ndjson');
  const translated = lines.map((line) => translateJournalLine(line, context));
  // Эскалация и завершение фоновой команды — пробуждающие, без событий.
  assert.equal(translated[0].event, undefined);
  assert.equal(translated[1].event, undefined);
  // Итог — терминальное уведомление головного сеанса.
  const terminal = translated[2].event;
  assert.equal(terminal?.type, 'run-completed');
  if (terminal?.type === 'run-completed') {
    assert.match(terminal.report.conclusion, /^Изменение модели не доведено/);
    assert.equal(terminal.outcome, 'not_completed');
    assert.ok(Array.isArray(terminal.report.verified));
  }
});

test('итоги: «принято» и «отклонено» — производные фикстуры', async () => {
  const context = await fixtureContext();
  const accepted = translateJournalLine((await fixtureLines('terminal-accepted.ndjson'))[0], context);
  assert.equal(accepted.event?.type, 'run-completed');
  assert.equal(accepted.event?.type === 'run-completed' ? accepted.event.outcome : null, 'accepted');
  const rejected = translateJournalLine((await fixtureLines('terminal-rejected.ndjson'))[0], context);
  assert.equal(rejected.event?.type === 'run-completed' ? rejected.event.outcome : null, 'rejected');
});

test('нераспознанное первое предложение conclusion — исход не определён', async () => {
  const context = await fixtureContext();
  const line = (await fixtureLines('terminal-not-completed.ndjson'))[0].replaceAll('Изменение модели не доведено', 'Модель готова к труду');
  const translated = translateJournalLine(line, context);
  assert.equal(translated.event?.type, 'run-completed');
  assert.equal(translated.event?.type === 'run-completed' ? translated.event.outcome : 'x', undefined);
});

test('неизвестный тип и битая строка — пропущены и посчитаны', async () => {
  const context = await fixtureContext();
  const unknownType = translateJournalLine(
    JSON.stringify({ type: 'workflow.run.progress', payload: { runId: context.runId, eventType: 'node-panicked', payload: {} } }),
    context,
  );
  assert.equal(unknownType.event, undefined);
  assert.equal(unknownType.unrecognized, true);

  const modelStream = translateJournalLine(JSON.stringify({ type: 'model.streaming', payload: {} }), context);
  assert.equal(modelStream.unrecognized, true);

  const broken = translateJournalLine('{"type":"workflow.run.progress"', context);
  assert.equal(broken.unrecognized, true);
  assert.equal(broken.event, undefined);
});

test('знакомый тип в непривычной форме — пропущен и посчитан', async () => {
  const context = await fixtureContext();
  const malformed = translateJournalLine(
    JSON.stringify({ type: 'workflow.run.progress', payload: { runId: context.runId, eventType: 'escalation-raised', payload: { qid: 'q' } } }),
    context,
  );
  assert.equal(malformed.event, undefined);
  assert.equal(malformed.unrecognized, true);
});

test('записи супервизора: heartbeat, старт, выход процесса', () => {
  const context: TranslationContext = { runId: null, sessionId: null };
  const heartbeat = translateJournalLine('{"supervisor":"heartbeat","ts":1796928508413}', context);
  assert.equal(heartbeat.supervisorAt, 1796928508413);
  assert.equal(heartbeat.event, undefined);

  const started = translateJournalLine('{"supervisor":"process-started","ts":1,"pid":42,"sessionId":"s-1"}', context);
  assert.equal(started.supervisorAt, 1);

  const exit = translateJournalLine('{"supervisor":"process-exit","ts":2,"code":1,"signal":null}', context);
  assert.equal(exit.event?.type, 'process-exited');
  assert.equal(exit.supervisorAt, 2);
  if (exit.event?.type === 'process-exited') {
    assert.equal(exit.event.stopped, undefined);
  }
});

test('узлы: node-dispatched → node-started, node-progress и node-settled', async () => {
  const context = await fixtureRunContext('run-nodes.ndjson');
  const translated = (await fixtureLines('run-nodes.ndjson')).map((line) => translateJournalLine(line, context));

  const started = translated[0].event;
  assert.equal(started?.type, 'node-started', 'node-dispatched с именем LLM-агента');
  if (started?.type === 'node-started') {
    assert.equal(started.instance, 'ask#1:1');
    assert.equal(started.agentName, 'Аналитик');
    assert.equal(started.stage, 'Шаг 1. Сформировать черновик из Намерения');
  }

  // Узел без имени LLM-агента — команда процесса: события нет, не считается.
  assert.equal(translated[1].event, undefined, 'без LLM-агента нет node-started');
  assert.equal(translated[1].unrecognized, undefined);

  const progressed = translated[2].event;
  assert.equal(progressed?.type, 'node-progressed');
  if (progressed?.type === 'node-progressed') {
    assert.equal(progressed.instance, 'ask#1:1');
    assert.equal(progressed.toolCalls, 17);
    assert.equal(progressed.lastTool, 'submit_result');
  }

  assert.equal(translated[3].event?.type, 'node-settled', 'выход узла с LLM-агентом');
  assert.equal(translated[4].event?.type, 'node-settled', 'выход узла без LLM-агента');
});

test('известные события сеанса пропускаются без счёта — все семь типов', async () => {
  const context = await fixtureRunContext('run-known.ndjson');
  const lines = await fixtureLines('run-known.ndjson');
  const types = lines.map((line) => (JSON.parse(line) as { payload: { eventType: string } }).payload.eventType);
  assert.deepEqual([...new Set(types)].sort(), [
    'actor-created',
    'artifact-published',
    'node-executing',
    'node-queued',
    'run-settled',
    'run-started',
    'usage-updated',
  ]);
  for (const line of lines) {
    const translated = translateJournalLine(line, context);
    assert.equal(translated.event, undefined, line);
    assert.equal(translated.unrecognized, undefined, line);
  }
});

test('находка: строка report → finding-reported с целью и попыткой', async () => {
  const context = await fixtureRunContext('run-finding.ndjson');
  const [line] = await fixtureLines('run-finding.ndjson');
  const event = translateJournalLine(line, context).event;
  assert.equal(event?.type, 'finding-reported');
  if (event?.type === 'finding-reported') {
    assert.equal(event.finding, 'Сверка 3, postgresql, попытка 1: в таблице user нет колонки email');
  }
});

test('строку таблицы решает форма item — artifactId не обязан быть attempts', async () => {
  const context = await fixtureContext();
  const line = JSON.stringify({
    type: 'workflow.run.progress',
    payload: { runId: context.runId, eventType: 'report', payload: { artifactId: 'other', item: { attempt: 2, stage: 'накат', result: 'применено' } } },
  });
  assert.equal(translateJournalLine(line, context).event?.type, 'stage-reported');
});

test('записи супервизора: снимок стоп-знака, сигнал остановки, выход с признаком', () => {
  const context: TranslationContext = { runId: null, sessionId: null };
  const snapshot = translateJournalLine('{"supervisor":"stop-snapshot","ts":11}', context);
  assert.equal(snapshot.supervisorAt, 11);
  assert.equal(snapshot.event, undefined);
  assert.equal(snapshot.unrecognized, undefined);

  const requested = translateJournalLine('{"supervisor":"stop-requested","ts":12}', context);
  assert.equal(requested.supervisorAt, 12);
  assert.equal(requested.unrecognized, undefined);

  const stopped = translateJournalLine('{"supervisor":"process-exit","ts":13,"code":null,"signal":"SIGKILL","stopped":true}', context);
  assert.equal(stopped.event?.type, 'process-exited');
  assert.equal(stopped.supervisorAt, 13);
  if (stopped.event?.type === 'process-exited') {
    assert.equal(stopped.event.stopped, true);
  }
});

test('фикстуры не содержат секретов', async () => {
  for (const name of await readdir(fixtures)) {
    if (!name.endsWith('.ndjson')) continue;
    const content = await readFile(join(fixtures, name), 'utf8');
    for (const secret of ['ZAI_AUTH_TOKEN', 'POSTGRES_PASSWORD', 'OPENSEARCH_ADMIN_PASSWORD', 'Bearer ']) {
      assert.equal(content.includes(secret), false, `${secret} в ${name}`);
    }
  }
});

/** Контекст по строкам самой фикстуры: идентификатор запуска — из строк;
 *  уведомлений в новых фикстурах нет — сеанс не важен. */
async function fixtureRunContext(name: string): Promise<TranslationContext> {
  const lines = await fixtureLines(name);
  const runId = lines
    .map((line) => JSON.parse(line) as { payload?: { runId?: string } })
    .find((parsed) => parsed.payload?.runId !== undefined)?.payload?.runId ?? null;
  return { runId, sessionId: null };
}

test('новые фикстуры: каждая строка переводится без падения (задача 2.1)', async () => {
  for (const name of ['run-nodes.ndjson', 'run-known.ndjson', 'run-finding.ndjson']) {
    const context = await fixtureRunContext(name);
    const lines = await fixtureLines(name);
    assert.ok(lines.length > 0, `${name} не пуста`);
    for (const line of lines) {
      translateJournalLine(line, context);
    }
  }
});

test('новые фикстуры: задания субагентов скрыты заглушками', async () => {
  const stub = /^Заглушка: /;
  for (const name of ['run-nodes.ndjson', 'run-known.ndjson']) {
    for (const line of await fixtureLines(name)) {
      const parsed = JSON.parse(line) as {
        payload?: { payload?: { instructionsHead?: unknown; persona?: { system?: unknown } } };
      };
      const head = parsed.payload?.payload?.instructionsHead;
      if (head !== undefined) assert.match(String(head), stub);
      const system = parsed.payload?.payload?.persona?.system;
      if (system !== undefined) assert.match(String(system), stub);
    }
  }
});
