// Задача 2.1 изменения model-change-v2: контрактный тест процесса. Тело
// model-change-v2.dwf.ts разбирается парсером TypeScript без синтаксических
// диагностик; каждое имя, переданное помощнику call (и readFiles), входит в
// перечень TOOL_NAMES публичного входа операции «Инструмент»; в тексте нет
// запрещённых обращений — дерева исходников forge, имени сценария шага 2,
// git из world.run, files.glob и files.read.
//
// Задача 2.2 изменения model-change-v2-bridge: мост — файл рядом со сценарием —
// путь .zcode/workflows/<имя>.mjs найден в тексте, файл существует, world.run
// один, абсолютных путей нет; блок метаданных — валидный YAML (пакет yaml):
// description и whenToUse — строки, args.intent.required истинно. Самопроверка —
// на строках с каждым запрещённым обращением, прежней константой TOOLS_CLI и
// абсолютным путём проверяющие функции находят нарушение.
//
// Задача 4.3 изменения model-change-delivery: запуск моста сведён к одному
// помощнику runBridge с подкомандами call и deliver; карточка файла
// (artifact.file) публикуется только по пути, который начинается переменной
// destination, — проверка по синтаксическому дереву, самопроверка на карточке
// с чужим путём находит нарушение; аргумент destination — строка без required.
//
// Задача 2.1 изменения model-change-s3: аргумент запуска model — имя модели
// в S3 — обязателен, прежний project снят; умолчание назначения — models/<model>,
// его вычисляет процесс.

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

/** Карточки файла (artifact.file) с путём вне каталога назначения: путь —
 *  шаблонная строка, которая начинается переменной destination. Карточка
 *  читает рабочий каталог запуска — процессу нельзя читать дерево forge. */
function fileCardsOutsideDestination(source: ts.SourceFile): string[] {
  const outside: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'artifact.file') {
      const path = node.arguments[1];
      const startsWithDestination =
        path !== undefined &&
        ts.isTemplateExpression(path) &&
        path.head.text === '' &&
        path.templateSpans.length > 0 &&
        ts.isIdentifier(path.templateSpans[0].expression) &&
        path.templateSpans[0].expression.text === 'destination';
      if (!startsWithDestination) {
        outside.push(path === undefined ? '<путь не задан>' : path.getText(source));
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return outside;
}

/** Подкоманды, с которыми процесс запускает мост: первый элемент массива аргументов в вызовах runBridge. */
function bridgeSubcommands(source: ts.SourceFile): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'runBridge') {
      const first = node.arguments[0];
      const subcommand = first !== undefined && ts.isArrayLiteralExpression(first) ? first.elements[0] : undefined;
      if (subcommand !== undefined && ts.isStringLiteralLike(subcommand)) {
        names.push(subcommand.text);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return names;
}

function parseLine(line: string): ts.SourceFile {
  return ts.createSourceFile('check.ts', line, ts.ScriptTarget.Latest, true);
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

test('открытие и публикация — раскладка 5: сумма манифеста из ответа открытия, строковая версия в ссылке, без номера Версии модели', () => {
  // Задача 7.1 изменения s3-layout-4: номеров Версии модели и файла
  // конфигурации целей в контракте процесса нет.
  assert.equal(workflowText.includes('baseManifestSha256'), true, 'открытие читает сумму манифеста базовой Версии модели');
  assert.match(workflowText, /interface VersionReference \{[^}]*version: string;/, 'версия в ссылке — строка');
  for (const former of [/\bbaseVersion\b/, /\bpublishedVersion\b/, /forge\.yaml/, /манифестом версии/]) {
    assert.equal(former.test(workflowText), false, String(former));
  }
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

test('мост запускается одним помощником с подкомандами call, deliver и inspect', () => {
  const source = parseWorkflow();
  assert.deepEqual(bridgeSubcommands(source), ['call', 'deliver', 'inspect']);
  assert.equal((workflowText.match(/await runBridge\(/g) ?? []).length, 3, 'у моста три входа: вызов Инструмента, доставка и осмотр назначения');
});

test('карточка файла публикуется только по пути внутри каталога назначения', () => {
  const source = parseWorkflow();
  assert.deepEqual(fileCardsOutsideDestination(source), []);
  assert.equal((workflowText.match(/artifact\.file\(/g) ?? []).length, 1, 'карточка файла одна — инструкция комплекта');
});

test('блок метаданных — валидный YAML', () => {
  const start = workflowText.indexOf('/* zcode-workflow');
  const end = workflowText.indexOf('*/', start);
  assert.ok(start !== -1 && end !== -1, 'блок метаданных не найден');
  const meta = parse(workflowText.slice(start + '/* zcode-workflow'.length, end)) as {
    description?: unknown;
    whenToUse?: unknown;
    args?: { intent?: { required?: unknown }; model?: { required?: unknown }; project?: { required?: unknown }; destination?: Record<string, unknown> };
  };
  assert.equal(typeof meta.description, 'string', 'description не строка');
  assert.equal(typeof meta.whenToUse, 'string', 'whenToUse не строка');
  assert.equal(meta.args?.intent?.required === true, true, 'args.intent.required не истинно');
  assert.equal(meta.args?.model?.required === true, true, 'args.model.required не истинно: имя модели в S3 обязательно');
  assert.equal(meta.args?.project?.required === true, true, 'args.project.required не истинно: проект-потребитель в адресе S3 обязателен');
  assert.equal('package' in (meta.args ?? {}), false, 'аргумент package снят: пространство имён выводится из записи рабочего каталога');
  assert.equal(typeof meta.args?.destination, 'object', 'args.destination не описан');
  assert.equal(meta.args?.destination?.type, 'string', 'args.destination.type не string');
  assert.equal('required' in (meta.args?.destination ?? {}), false, 'у args.destination нет умолчания в блоке — назначение вычисляет процесс');
  assert.equal('default' in (meta.args?.destination ?? {}), false, 'умолчание destination — models/<project>, его вычисляет процесс');
  // Умолчание назначения вычисляется в теле процесса из имени проекта:
  // комплект и Версия модели — на проект, а не на модель (задача 6.1 изменения apply-data-per-project).
  assert.equal(workflowText.includes('`models/${consumerProject}`'), true, 'умолчание назначения — адрес проекта models/<project>');
  assert.equal(workflowText.includes('`models/${consumerProject}/${model}`'), false, 'умолчание назначения больше не зависит от модели');
  assert.equal(workflowText.includes('Версия модели проекта ${consumerProject}'), true, 'отчёт называет Версию модели проекта');
});

test('контракт Аналитика: файл модели — <модель>.proto, пакеты других моделей не меняются, имена уникальны в модуле', () => {
  // Задача 6.3 изменения apply-data-per-project.
  assert.equal(workflowText.includes('model.proto'), false, 'суффикс model.proto ушёл из сценария: файл модели — <модель>.proto по адресу пакета');
  assert.equal(workflowText.includes('forge.<имя проекта>'), false, 'оговорка о пакете forge.<имя проекта> снята: пространство имён выводится из записи');
  assert.equal(workflowText.includes('пакеты других моделей проекта'), true, 'контракт называет пакеты других моделей проекта');
  assert.equal(workflowText.includes('не меняй'), true, 'контракт запрещает менять пакеты других моделей проекта');
  assert.equal(workflowText.includes('уникальны во всём модуле'), true, 'контракт требует имена, уникальные во всём модуле');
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

  // Карточка файла — по синтаксическому дереву: путь вне назначения найден, внутри — нет.
  const cardOutside: [string, string][] = [
    ['путь переменной материала', 'await artifact.file("draft", draftPath, { title: "Черновик" });'],
    ['путь каталога проекта', 'await artifact.file("kit", `${project}/kit/README.md`, { title: "Инструкция" });'],
    ['путь строки', 'await artifact.file("kit", ".zcode/workflows/forge-bridge.mjs", { title: "Мост" });'],
    ['путь после другого текста', 'await artifact.file("kit", `kit/${destination}`, { title: "Инструкция" });'],
    ['путь не задан', 'await artifact.file("kit");'],
  ];
  for (const [label, line] of cardOutside) {
    assert.equal(fileCardsOutsideDestination(parseLine(line)).length, 1, `строка с ${label} не найдена проверяющей функцией`);
  }
  assert.deepEqual(fileCardsOutsideDestination(parseLine('await artifact.file("kit", `${destination}/kit/README.md`, { title: "…" });')), []);
  assert.deepEqual(bridgeSubcommands(parseLine('const run = await runBridge(["deliver", JSON.stringify({ project, destination })]);')), ['deliver']);
  assert.deepEqual(bridgeSubcommands(parseLine('const run = await runBridge(subcommand, [project]);')), []);
});
