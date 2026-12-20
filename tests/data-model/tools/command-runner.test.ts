// Задача 2.2: исполнитель команды на node -e без служб — аргумент
// со спецсимволами приходит дословно, код команды возвращается,
// добавленная переменная окружения видна процессу, превышение предела
// останавливает процесс и даёт отказ. Регрессия: многобайтный символ
// UTF-8, разрезанный границей куска, приходит целым.

import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeToolCommandRunner } from '../../../src/data-model/tools/infrastructure/command-runner.ts';
import type { ToolCommand } from '../../../src/data-model/tools/application/contracts.ts';

const runner = new NodeToolCommandRunner({
  forgeRoot: process.cwd(),
  env: { PATH: process.env.PATH },
});

function command(args: readonly string[], timeoutMs = 5_000): ToolCommand {
  return { script: '-e', args, timeoutMs };
}

test('аргумент с кавычками и точкой с запятой приходит дословально', async () => {
  const special = 'a"; rm -rf /; echo "b';
  const outcome = await runner.run(
    command(['console.log(process.argv[1])', special]),
    {},
  );
  assert.equal(outcome.kind, 'completed');
  if (outcome.kind === 'completed') {
    assert.equal(outcome.result.exitCode, 0);
    assert.equal(outcome.result.stdout, `${special}\n`);
    assert.equal(outcome.result.ok, true);
    assert.match(outcome.result.command, /node -e/);
  }
});

test('код возврата команды возвращается, stderr собирается', async () => {
  const outcome = await runner.run(
    command(['process.stderr.write("причина"); process.exit(5)']),
    {},
  );
  assert.equal(outcome.kind, 'completed');
  if (outcome.kind === 'completed') {
    assert.equal(outcome.result.exitCode, 5);
    assert.equal(outcome.result.stderr, 'причина');
    assert.equal(outcome.result.ok, false);
  }
});

test('добавленная переменная окружения видна процессу', async () => {
  const outcome = await runner.run(
    command(['console.log(process.env.FORGE_PROBE)']),
    { FORGE_PROBE: 'видна' },
  );
  assert.equal(outcome.kind, 'completed');
  if (outcome.kind === 'completed') {
    assert.equal(outcome.result.stdout, 'видна\n');
  }
});

test('многобайтный символ UTF-8, разрезанный границей куска, приходит целым', async () => {
  // Команда пишет байты символа «Р» двумя записями с паузой: на канале это
  // два куска, декодирование каждого отдельно дало бы знаки замены.
  const outcome = await runner.run(
    command([
      'process.stdout.write(Buffer.from([0xd0])); setTimeout(() => process.stdout.write(Buffer.from([0xa0, 0x0a])), 50)',
    ]),
    {},
  );
  assert.equal(outcome.kind, 'completed');
  if (outcome.kind === 'completed') {
    assert.equal(outcome.result.stdout, 'Р\n');
  }
});

test('превышение предела ожидания останавливает процесс и даёт отказ', async () => {
  const started = Date.now();
  const outcome = await runner.run(
    command(['setTimeout(() => process.exit(0), 60_000)'], 300),
    {},
  );
  assert.equal(outcome.kind, 'refused');
  if (outcome.kind === 'refused') {
    assert.match(outcome.reason, /предел ожидания/);
  }
  assert.ok(Date.now() - started < 10_000, 'процесс остановлен, а не ждёт минуту');
});
