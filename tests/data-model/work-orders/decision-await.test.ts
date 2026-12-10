// Задача 5.5: Инструмент ожидания решения — маркер с pid, ожидание до 540 с
// по умолчанию (здесь короче), ответ печатается ровно. Ответ пришёл — код 0
// и тот же текст; время истекло — код 1 с сообщением запустить снова;
// вопрос закрыт — код 1; Наряд не найден или аргументы не разобраны — код 2.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { FileWorkOrderRepository } from '../../../src/data-model/work-orders/infrastructure/files/repository.ts';
import { FileWorkOrderStore, runDirPath } from '../../../src/data-model/work-orders/infrastructure/files/store.ts';
import { FileDecisionSignal } from '../../../src/data-model/work-orders/infrastructure/files/decision-signal.ts';

const cli = join(import.meta.dirname, '../../../src/data-model/work-orders/cli.ts');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], env: NodeJS.ProcessEnv, cwd = process.cwd()): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env, cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

async function prepare(): Promise<{ dir: string; env: NodeJS.ProcessEnv }> {
  const dir = await mkdtemp(join(tmpdir(), 'forge-wo-await-'));
  const wo = WorkOrder.create('wo-1', 'Модель заказов', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  wo.start();
  await new FileWorkOrderRepository(dir).save(wo);
  return { dir, env: { ...process.env, WORK_ORDERS_DIR: dir } };
}

test('ответ пришёл — код 0 и тот же текст, маркер снят', async () => {
  const { dir, env } = await prepare();
  const signal = new FileDecisionSignal(dir);
  const waiting = runCli(['decision', 'await', 'wo-1', 'q-1', '--timeout', '10'], env);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await signal.submit('wo-1', 1, 'q-1', 'отвечает человек: продолжить');
  const result = await waiting;

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, 'отвечает человек: продолжить\n');
  const marker = await readFile(join(runDirPath(dir, 'wo-1', 1), 'decisions/q-1.waiting'), 'utf8').catch(() => undefined);
  assert.equal(marker, undefined, 'маркер снят');
});

test('ответ уже лежит — код 0 сразу', async () => {
  const { dir, env } = await prepare();
  await new FileDecisionSignal(dir).submit('wo-1', 1, 'q-1', 'отвечает человек: прекратить');
  const result = await runCli(['decision', 'await', 'wo-1', 'q-1'], env);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'отвечает человек: прекратить\n');
});

test('время истекло — код 1 с сообщением запустить снова', async () => {
  const { dir, env } = await prepare();
  const result = await runCli(['decision', 'await', 'wo-1', 'q-1', '--timeout', '1'], env);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /запустите команду снова/);
});

test('вопрос закрыт — код 1', async () => {
  const { dir, env } = await prepare();
  const journalPath = join(runDirPath(dir, 'wo-1', 1), 'stream.ndjson');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(runDirPath(dir, 'wo-1', 1)), { recursive: true });
  await writeFile(
    journalPath,
    `${JSON.stringify({ type: 'workflow.run.progress', payload: { runId: 'r', eventType: 'escalation-resolved', payload: { qid: 'q-1', answer: 'x' } } })}\n`,
  );
  const result = await runCli(['decision', 'await', 'wo-1', 'q-1', '--timeout', '1'], env);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /вопрос уже закрыт/);
});

test('Наряд не найден — код 2; аргументы не разобраны — код 2', async () => {
  const { env } = await prepare();
  const missing = await runCli(['decision', 'await', 'wo-missing', 'q-1'], env);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /Наряда нет/);

  const noArgs = await runCli(['decision', 'await'], env);
  assert.equal(noArgs.code, 2);
  assert.match(noArgs.stderr, /вызов/);

  const badFlag = await runCli(['decision', 'await', 'wo-1', 'q-1', '--timeout', 'ноль'], env);
  assert.equal(badFlag.code, 2);

  const unknown = await runCli(['серв', 'что-то'], env);
  assert.equal(unknown.code, 2);
});
