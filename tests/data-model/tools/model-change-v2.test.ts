// Задача 2.1 изменения model-change-v2: контрактный тест процесса. Тело
// model-change-v2.dwf.ts разбирается парсером TypeScript без синтаксических
// диагностик; каждое имя, переданное помощнику call (и readFiles), входит в
// перечень TOOL_NAMES публичного входа операции «Инструмент»; в тексте нет
// запрещённых обращений — дерева исходников forge, имени сценария шага 2,
// git из world.run, files.glob, files.read и artifact.file.
//
// Задача 2.2 изменения model-change-v2-bridge: мост — файл рядом со сценарием —
// путь .zcode/workflows/<имя>.mjs найден в тексте, файл существует, world.run
// один, абсолютных путей нет; блок метаданных — валидный YAML (пакет yaml):
// description и whenToUse — строки, args.intent.required истинно. Самопроверка —
// на строках с каждым запрещённым обращением, прежней константой TOOLS_CLI и
// абсолютным путём проверяющие функции находят нарушение.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { parse } from 'yaml';
import { TOOL_NAMES } from '../../../src/data-model/tools/index.ts';

const workflowPath = join(import.meta.dirname, '../../../.zcode/workflows/model-change-v2.dwf.ts');
const workflowText = readFileSync(workflowPath, 'utf8');

/** parseDiagnostics — внутреннее свойство разбора SourceFile; тип объявлен локально. */
interface ParsedSourceFile extends ts.SourceFile {
  parseDiagnostics: readonly ts.Diagnostic[];
}

/** Разбор тела процесса: источник и синтаксические диагностики. */
function parseWorkflow(): ParsedSourceFile {
  return ts.createSourceFile(workflowPath, workflowText, ts.ScriptTarget.Latest, true) as ParsedSourceFile;
}

/** Запрещённые обращения: дерево исходников forge, сценарий шага 2, git и харнес-доступ к файлам. */
const forbidden = [
  'src/data-model/',
  'model-change.step2',
  'world.run("git"',
  'git.',
  'files.glob',
  'files.read',
  'artifact.file',
];

/** Возвращает запрещённые строки, найденные в тексте. */
function findForbidden(text: string): string[] {
  return forbidden.filter((token) => text.includes(token));
}

/** Абсолютный путь — строковый литерал, начинающийся с косой черты. */
function findAbsolutePaths(text: string): string[] {
  const matches = text.match(/(['"`])\/[^\s'"`]/g);
  return matches === null ? [] : [...matches];
}

/** Имена, переданные первыми аргументами-литералами в call и readFiles. */
function calledNames(source: ts.SourceFile): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const callee = node.expression.getText(source);
      const first = node.arguments[0];
      if ((callee === 'call' || callee === 'readFiles') && ts.isStringLiteralLike(first)) {
        names.push(first.text);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return names;
}

test('тело процесса разбирается парсером TypeScript без синтаксических диагностик', () => {
  const source = parseWorkflow();
  assert.deepEqual(
    source.parseDiagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
    [],
  );
});

test('каждое имя в call и readFiles входит в перечень TOOL_NAMES', () => {
  const source = parseWorkflow();
  const names = calledNames(source);
  assert.ok(names.length >= 10, `ожидалось не меньше 10 вызовов, собрано: ${names.length}`);
  const unknown = names.filter((name) => !TOOL_NAMES.includes(name as (typeof TOOL_NAMES)[number]));
  assert.deepEqual(unknown, []);
});

test('в тексте процесса нет запрещённых обращений', () => {
  assert.deepEqual(findForbidden(workflowText), []);
});

test('мост — файл рядом со сценарием', () => {
  const match = workflowText.match(/\.zcode\/workflows\/([A-Za-z0-9._-]+\.mjs)/);
  assert.notEqual(match, null, 'путь .zcode/workflows/<имя>.mjs не найден в тексте сценария');
  const bridgeName = match?.[1] as string;
  assert.equal(
    existsSync(join(import.meta.dirname, '../../../.zcode/workflows', bridgeName)),
    true,
    `файл моста ${bridgeName} не существует в каталоге сценария`,
  );
  assert.equal((workflowText.match(/world\.run\(/g) ?? []).length, 1, 'world.run встречается не один раз');
  assert.deepEqual(findAbsolutePaths(workflowText), []);
});

test('блок метаданных — валидный YAML', () => {
  const start = workflowText.indexOf('/* zcode-workflow');
  const end = workflowText.indexOf('*/', start);
  assert.ok(start !== -1 && end !== -1, 'блок метаданных не найден');
  const meta = parse(workflowText.slice(start + '/* zcode-workflow'.length, end)) as {
    description?: unknown;
    whenToUse?: unknown;
    args?: { intent?: { required?: unknown } };
  };
  assert.equal(typeof meta.description, 'string', 'description не строка');
  assert.equal(typeof meta.whenToUse, 'string', 'whenToUse не строка');
  assert.equal(meta.args?.intent?.required === true, true, 'args.intent.required не истинно');
});

test('самопроверка: проверяющие функции находят каждое нарушение', () => {
  const violating: [string, string][] = [
    ['дерево исходников forge', 'const bridge = readFileSync("src/data-model/tools/cli.ts");'],
    ['файл команды формирования', 'const check1 = await world.run("node", ["src/data-model/data-modeling/cli.ts", project, "check"]);'],
    ['файл команды вывода', 'const output = await world.run("node", ["src/data-model/apply/cli.ts", project]);'],
    ['файл команды Сверки', 'const pgRun = world.run("node", ["src/data-model/verification/cli.ts", project, "--target", "postgresql"]);'],
    ['сценарий шага 2', 'const prepared = await world.run("node", [".zcode/workflows/model-change.step2.ts", "prepare"]);'],
    ['git из world.run', 'const status = await world.run("git", ["status", "--porcelain"]);'],
    ['обращение к git', 'const branch = git.branch();'],
    ['files.glob', 'const draftFiles = await files.glob(`${project}/proto/**/model.proto`);'],
    ['files.read', 'const text = await files.read(`${project}/buf.yaml`);'],
    ['artifact.file', 'await artifact.file("draft", draftPath, { title: "Черновик" });'],
    ['прежняя константа TOOLS_CLI', 'const TOOLS_CLI = "src/data-model/tools/cli.ts";'],
    ['абсолютный путь', 'const cli = "/home/user/forge/cli.ts";'],
  ];
  for (const [label, line] of violating) {
    if (label === 'абсолютный путь') {
      assert.ok(findAbsolutePaths(line).length >= 1, `строка с ${label} не найдена проверяющей функцией`);
    } else {
      assert.ok(findForbidden(line).length >= 1, `строка с ${label} не найдена проверяющей функцией`);
    }
  }
  // Чистая строка обращений не находит.
  assert.deepEqual(findForbidden('const check1 = await call("model_check", { project });'), []);
  assert.deepEqual(findAbsolutePaths('const bridge = ".zcode/workflows/forge-bridge.mjs";'), []);
});
