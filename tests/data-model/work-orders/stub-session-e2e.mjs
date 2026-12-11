// Подставной сеанс Agent CLI для сквозного теста: печатает ход процесса
// из фикстур до вопроса стоп-знака, ищет файл ответа в каталоге нарядов
// (его пишет сервер по submit_decision), печатает разрешение вопроса
// с дословным ответом и итог. Режимы: wait-answer (умолчание), no-result —
// запуск без итога, wait-signal — ход до вопроса стоп-знака и ожидание
// сигнала остановки: сеанс сам не выходит, его завершает супервизор.
// Итог задаётся переменной STUB_TERMINAL, каталог нарядов — STUB_WORK_ORDERS_DIR.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const fixtures = new URL('./fixtures/', import.meta.url);
const mode = process.env.STUB_SESSION_MODE ?? 'wait-answer';
const terminalName = process.env.STUB_TERMINAL ?? 'terminal-accepted.ndjson';
const workOrdersDir = process.env.STUB_WORK_ORDERS_DIR ?? '';

const lines = (await readFile(new URL('run-progress.ndjson', fixtures), 'utf8'))
  .trim()
  .split('\n')
  .filter((line) => !line.includes('dwfrun-foreign-run-0000'));

if (mode === 'no-result') {
  process.stdout.write(`${lines.find((line) => line.includes('"eventType":"run-launched"'))}\n`);
  process.exit(0);
}

const raisedAt = lines.findIndex((line) => line.includes('"eventType":"escalation-raised"'));
if (raisedAt === -1) {
  console.error('в фикстуре нет вопроса стоп-знака');
  process.exit(1);
}
for (const line of lines.slice(0, raisedAt + 1)) {
  process.stdout.write(`${line}\n`);
}

if (mode === 'wait-signal') {
  // Сеанс сам не выходит: ждёт сигнала остановки — супервизор завершает
  // его SIGTERM по файлу stop.requested.
  setInterval(() => {}, 60_000);
} else {
  const raised = JSON.parse(lines[raisedAt]).payload;
  const { runId } = raised;
  const { qid } = raised.payload;

  /** Ищет файл ответа по каталогу нарядов: decisions-каталог любого запуска. */
  async function findAnswerFile() {
    for (const order of await readdir(workOrdersDir, { withFileTypes: true }).catch(() => [])) {
      if (!order.isDirectory()) continue;
      const runsDir = join(workOrdersDir, order.name, 'runs');
      for (const run of await readdir(runsDir, { withFileTypes: true }).catch(() => [])) {
        const decisions = join(runsDir, run.name, 'decisions');
        for (const file of await readdir(decisions).catch(() => [])) {
          if (file.endsWith('.json')) {
            return join(decisions, file);
          }
        }
      }
    }
    return null;
  }

  const deadline = Date.now() + 60_000;
  let answer = null;
  let answeredQid = qid;
  while (Date.now() < deadline) {
    const file = await findAnswerFile();
    if (file !== null) {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      answeredQid = parsed.questionId;
      answer = parsed.answer;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (answer === null) {
    console.error('ответа нет: файл решения не появился');
    process.exit(1);
  }
  process.stdout.write(
    `${JSON.stringify({ type: 'workflow.run.progress', payload: { runId, eventType: 'escalation-resolved', payload: { qid: answeredQid, answer } } })}\n`,
  );
  process.stdout.write(await readFile(new URL(terminalName, fixtures)));
  process.exit(0);
}
