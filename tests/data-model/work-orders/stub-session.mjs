// Подставной сеанс Agent CLI для теста супервизора: печатает ход процесса
// и итог из фикстур, между ними — поток вывода модели и результат
// инструмента (супервизор обязан их в журнал не брать). Спит столько,
// сколько скажет переменная STUB_SESSION_SLEEP_MS, и выходит кодом 0.
import { readFile } from 'node:fs/promises';

const fixtures = new URL('./fixtures/', import.meta.url);
process.stdout.write(await readFile(new URL('run-progress.ndjson', fixtures)));
process.stdout.write(`${JSON.stringify({ type: 'model.streaming', payload: { delta: 'поток вывода модели' } })}\n`);
process.stdout.write(`${JSON.stringify({ type: 'tool.updated', payload: { name: 'Bash' } })}\n`);
const sleepMs = Number(process.env.STUB_SESSION_SLEEP_MS ?? 0);
if (sleepMs > 0) {
  await new Promise((resolve) => setTimeout(resolve, sleepMs));
}
process.stdout.write(await readFile(new URL('terminal-not-completed.ndjson', fixtures)));
