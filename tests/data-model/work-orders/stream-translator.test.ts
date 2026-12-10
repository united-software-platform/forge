// Задача 5.2: переводчик строк журнала — события по таблице D4, строки
// чужого запуска пропускаются, неизвестный тип пропущен и посчитан,
// нераспознанное первое предложение conclusion даёт неопределённый исход,
// фикстуры не содержат секретов.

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
    JSON.stringify({ type: 'workflow.run.progress', payload: { runId: context.runId, eventType: 'node-queued', payload: {} } }),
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
