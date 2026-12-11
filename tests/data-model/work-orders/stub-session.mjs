// Подставной сеанс Agent CLI для тестов супервизора: печатает ход процесса
// и итог из фикстур, между ними — поток вывода модели и результат
// инструмента (супервизор обязан их в журнал не брать). Спит столько,
// сколько скажет переменная STUB_SESSION_SLEEP_MS, и выходит кодом 0.
// Режимы (work-order-remote-parity): STUB_SESSION_STOP_SIGNS — номера
// стоп-знаков через запятую, вопросы печатаются до основного хода;
// STUB_SESSION_NO_EXIT — сеанс сам не выходит: игнорирует SIGTERM и держит
// дочерний процесс, который тоже игнорирует SIGTERM, — до SIGKILL группе.
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const fixtures = new URL('./fixtures/', import.meta.url);
let seq = 0;
function progress(eventType, payload) {
  seq += 1;
  process.stdout.write(
    `${JSON.stringify({
      type: 'workflow.run.progress',
      sessionId: 'sess-stub',
      seq,
      timestamp: Date.now(),
      payload: { runId: 'dwfrun-stub', eventType, payload },
    })}\n`,
  );
}

const stopSigns = (process.env.STUB_SESSION_STOP_SIGNS ?? '')
  .split(',')
  .map((part) => part.trim())
  .filter((part) => part !== '');
for (const sign of stopSigns) {
  progress('escalation-raised', {
    qid: `stub-q${sign}`,
    actorName: `Стоп-знак ${sign}`,
    question: `Стоп-знак ${sign} — вопрос подставного сеанса`,
    context: `Отчёт подставного стоп-знака ${sign}`,
  });
}

process.stdout.write(await readFile(new URL('run-progress.ndjson', fixtures)));
process.stdout.write(`${JSON.stringify({ type: 'model.streaming', payload: { delta: 'поток вывода модели' } })}\n`);
process.stdout.write(`${JSON.stringify({ type: 'tool.updated', payload: { name: 'Bash' } })}\n`);

if (process.env.STUB_SESSION_NO_EXIT === '1') {
  // Сеанс сам не выходит: игнорирует SIGTERM и держит дочерний процесс,
  // который тоже его игнорирует, — умирают только от SIGKILL группе.
  process.on('SIGTERM', () => {});
  const child = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 60_000);"],
    { stdio: 'ignore' },
  );
  child.unref();
  setInterval(() => {}, 60_000);
} else {
  const sleepMs = Number(process.env.STUB_SESSION_SLEEP_MS ?? 0);
  if (sleepMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
  }
  process.stdout.write(await readFile(new URL('terminal-not-completed.ndjson', fixtures)));
}
