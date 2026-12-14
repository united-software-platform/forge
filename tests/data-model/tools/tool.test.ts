// Задача 1.1: закрытый перечень имён инструментов, признак ok результата
// и правило «путь внутри корня forge». Пополнение model-versioning —
// четыре имени Версионирования, двадцать одно имя.

import test from 'node:test';
import assert from 'node:assert/strict';
import { insideRoot, TOOL_NAMES, ToolResult } from '../../../src/data-model/tools/domain/tool.ts';

const ROOT = '/work/forge';

test('в перечне двадцать одно имя без повторов', () => {
  assert.equal(TOOL_NAMES.length, 21);
  assert.equal(new Set(TOOL_NAMES).size, 21);
});

test('ok истинен только при коде 0', () => {
  const base = { command: 'node cli.ts', stdout: '', stderr: '' };
  assert.equal(new ToolResult({ ...base, exitCode: 0 }).ok, true);
  assert.equal(new ToolResult({ ...base, exitCode: 1 }).ok, false);
  assert.equal(new ToolResult({ ...base, exitCode: 2 }).ok, false);
  assert.equal(new ToolResult({ ...base, exitCode: -1 }).ok, false);
});

test('путь внутри корня принят — относительный и абсолютный', () => {
  assert.equal(insideRoot('models/kwork', ROOT), true);
  assert.equal(insideRoot('.', ROOT), true);
  assert.equal(insideRoot(`${ROOT}/models/kwork`, ROOT), true);
  assert.equal(insideRoot(ROOT, ROOT), true);
});

test('путь с «..», абсолютный вне корня и пустой отвергнуты', () => {
  assert.equal(insideRoot('../другой-проект', ROOT), false);
  assert.equal(insideRoot('models/../../x', ROOT), false);
  assert.equal(insideRoot('/tmp/project', ROOT), false);
  assert.equal(insideRoot('/work/forge-other/project', ROOT), false, 'префикс корня не спасает');
  assert.equal(insideRoot('', ROOT), false);
});
