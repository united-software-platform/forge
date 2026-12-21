// Задачи 2.1–2.7 изменения model-change-s3: поведение процесса на заглушках
// фасада. Тело model-change-v2.dwf.ts транслируется TypeScript в JavaScript и
// выполняется как асинхронная функция с заглушками глобальных имён процесса:
// world.run отвечает заготовками моста, субагенты — заготовками решений.
// Проверяется порядок запуска: открытие даёт рабочий каталог — его процесс
// передаёт всем Инструментам; черновик записывается после Сверки 1 и после
// вывода Данных наката; принятый материал публикуется, затем очистки, и лишь
// потом доставка — последний шаг. «Принято» — только при доставленном и
// сверенном комплекте; каталог назначения процесс трогает только после
// принятия. Настоящий компилятор и настоящий мост — вне этой проверки: их
// покрывают контрактный тест процесса и тесты моста. Задача 7.1 изменения
// s3-layout-4: открытие называет сумму манифеста базовой Версии модели,
// публикация — ссылку со строковой версией; пакеты стоп-знаков и отчёт
// называют Версия модели суммой манифеста, ответа инструментов — без
// forge.yaml и без номера. Сценарии: «Изменённое Изменение модели»,
// «Изменённая модель», «Версия опубликована», «Принято», «Комплект доставлен».

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const workflowPath = join(import.meta.dirname, '../../../.zcode/workflows/model-change-v2.dwf.ts');
const bridgeArgv0 = '.zcode/workflows/forge-bridge.mjs';

/** Тело процесса без блока метаданных, транслированное в JavaScript. */
const script = ts.transpileModule(readFileSync(workflowPath, 'utf8').replace(/^\/\* zcode-workflow[\s\S]*?\*\/\n/, ''), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

interface ToolRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface ShownFile {
  path: string;
  size: number;
  sha256: string;
  content: string;
}

interface DeliveryFile {
  path: string;
  source: 'model' | 'kit';
  size: number;
  sha256: string;
}

interface Finding {
  where: string;
  what: string;
  evidence: string;
  status: string;
  severity: string;
}

interface DeliveryState {
  destination: string;
  delivered: boolean;
  model: number;
  kit: number;
  reason: string;
}

interface WorkflowReport {
  conclusion: string;
  findings: Finding[];
  verified: string[];
  notCovered: string[];
  delivery: DeliveryState;
}

type BridgeCall =
  | { kind: 'call'; tool: string; args: unknown }
  | { kind: 'deliver'; args: unknown }
  | { kind: 'inspect'; destination: string };

interface Harness {
  calls: BridgeCall[];
  cards: { id: string; path?: string }[];
  markdowns: { id: string; text: string }[];
  prompts: Record<string, string>;
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...sources: string[]
) => (...values: unknown[]) => Promise<unknown>;

/** Имя модели в запусках теста и путь рабочего каталога из ответа открытия. */
const MODEL = 'orders';
const PROJECT = 'experience';
const WORK_DIR = '.tmp/model-work/wo-1';
/** Ссылка на Версию модели — из ответа публикации: проект, модель, версия
 *  прото строкой и сумма манифеста модели. */
const REFERENCE = { project: PROJECT, version: 'v1', sha256: 'a'.repeat(64) };
/** Сумма манифеста базовой Версии модели — из ответа открытия изменённого Изменения модели. */
const BASE_SHA = 'b'.repeat(64);
const REFERENCE_JSON = `{"project":"${PROJECT}","version":"v1","sha256":"${'a'.repeat(64)}"}`;

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function shown(path: string, content: string): ShownFile {
  return { path, size: Buffer.byteLength(content, 'utf8'), sha256: sha256(content), content };
}

/** Материал, который инструменты чтения показывают на стоп-знаках, — модуль
 *  без файла конфигурации целей. */
const draftFiles: ShownFile[] = [
  shown('buf.yaml', 'version: v2\n'),
  shown('proto/experience/orders/v1/orders.proto', 'syntax = "proto3";\n\nmessage Customer {\n}\n'),
  shown('vendor/googleapis/google/type/date.proto', 'syntax = "proto3";\n'),
];
const applyFiles: ShownFile[] = [
  shown('apply-data/changelogs/root-changelog.xml', '<databaseChangeLog/>\n'),
  shown('apply-data/changelogs/objects/tables/customer.sql', 'CREATE TABLE customer ();\n'),
  shown('apply-data/opensearch/customer.json', '{}\n'),
];
/** Файлы комплекта без показанной суммы — их сверяет только мост. */
const kitOnlyFiles = ['README.md', 'apply.sh', 'manifest.json', 'liquibase_libs/postgresql.jar'];

/** Перечень моста после доставки — равен показанному материалу. */
function deliveredFiles(): DeliveryFile[] {
  return [
    ...draftFiles.map((file) => ({ path: `model/${file.path}`, source: 'model' as const, size: file.size, sha256: file.sha256 })),
    ...applyFiles.map((file) => ({
      path: `kit/${file.path.slice('apply-data/'.length)}`,
      source: 'kit' as const,
      size: file.size,
      sha256: file.sha256,
    })),
    ...kitOnlyFiles.map((path) => ({ path: `kit/${path}`, source: 'kit' as const, size: 10, sha256: `kit-${path}` })),
  ];
}

function done(stdout: string): ToolRun {
  return { exitCode: 0, stdout, stderr: '' };
}

function listing(files: readonly ShownFile[]): ToolRun {
  return done(`${JSON.stringify({ files })}\n`);
}

/** Открытие Изменения модели — по умолчанию новое; вид, сумма манифеста
 *  базовой Версии модели и путь её комплекта — заданием: как их называет
 *  команда open раскладки 5. */
function openAnswer(options: { kind?: 'new' | 'changed'; baseManifestSha256?: string } = {}): ToolRun {
  const changed = (options.kind ?? 'new') === 'changed';
  const payload = {
    status: 'opened',
    workDir: WORK_DIR,
    changeId: 'wo-1',
    project: PROJECT,
    model: MODEL,
    kind: options.kind ?? 'new',
    ...(options.baseManifestSha256 === undefined ? {} : { baseManifestSha256: options.baseManifestSha256 }),
    ...(changed ? { baseKitDir: `${WORK_DIR}/base/kit` } : {}),
  };
  return done(`${JSON.stringify(payload)}\n`);
}

const PUBLISH_LINE = `${JSON.stringify({ status: 'published', project: PROJECT, ...{ model: MODEL }, version: REFERENCE.version, reference: REFERENCE })}\n`;

/** Ответы Инструментов — все шаги проходят до принятия. */
const toolAnswers: Record<string, () => ToolRun> = {
  verification_database_ping: () => done('Проверочная база данных доступна.'),
  model_versioning_open: () => openAnswer(),
  model_check: () => done('Нарушений нет.'),
  read_draft: () => listing(draftFiles),
  model_versioning_save: () => done(`${JSON.stringify({ status: 'saved', model: MODEL, changeId: 'wo-1', files: 7 })}\n`),
  model_apply_data_output: () => done('записан apply-data/changelogs/root-changelog.xml'),
  read_apply_data: () => listing(applyFiles),
  verification_database_prepare: () => done(''),
  model_apply_data_check: () => done('Данные наката применимы.'),
  verification_database_apply: () => done(''),
  model_db_verify: () => done('Модель из базы данных равна черновику.'),
  model_versioning_publish: () => done(PUBLISH_LINE),
  model_versioning_clean: () => done(`${JSON.stringify({ status: 'cleaned', workDir: WORK_DIR })}\n`),
  verification_database_clean: () => done(''),
};

interface RunOptions {
  args?: Record<string, unknown>;
  /** Ответ моста на доставку; по умолчанию — доставлено с перечнем, равным показанному. */
  deliver?: ToolRun;
  /** Правка перечня доставленных файлов — до ответа моста. */
  alter?: (files: DeliveryFile[]) => DeliveryFile[];
  /** Решение людей на стоп-знаке 3. */
  verdict?: 'accepted' | 'rejected';
  /** Ответ моста на осмотр назначения; по умолчанию — назначение годится. */
  inspect?: ToolRun;
  /** Ответ открытия Изменения модели; по умолчанию — новое в рабочем каталоге. */
  open?: ToolRun;
  /** Ответ записи черновика; по умолчанию — записано. */
  save?: ToolRun;
  /** Ответ публикации; по умолчанию — Версия модели со ссылкой: версия прото v1 и сумма манифеста. */
  publish?: ToolRun;
  /** Ответ очистки рабочего каталога; по умолчанию — убран. */
  cleanWork?: ToolRun;
  /** Ответ проверки доступности Проверочной базы данных; по умолчанию — доступна. */
  ping?: ToolRun;
  /** Карточка файла не публикуется. */
  cardFails?: boolean;
}

/** Один запуск процесса на заглушках: отчёт и журнал обращений к мосту. */
async function runWorkflow(options: RunOptions = {}): Promise<{ report: WorkflowReport; harness: Harness }> {
  const harness: Harness = { calls: [], cards: [], markdowns: [], prompts: {} };
  const deliverRun: ToolRun =
    options.deliver ??
    done(`${JSON.stringify({ destination: '', files: (options.alter ?? ((files) => files))(deliveredFiles()), removed: [] })}\n`);

  const world = {
    async run(command: string, argv: readonly string[]): Promise<ToolRun> {
      assert.equal(command, 'node', 'процесс запускает только node');
      assert.equal(argv[0], bridgeArgv0, 'процесс запускает только мост-файл');
      if (argv[1] === 'call') {
        harness.calls.push({ kind: 'call', tool: argv[2] as string, args: JSON.parse(argv[3] as string) });
        const answer =
          argv[2] === 'model_versioning_open' && options.open !== undefined
            ? options.open
            : argv[2] === 'model_versioning_save' && options.save !== undefined
              ? options.save
              : argv[2] === 'model_versioning_publish' && options.publish !== undefined
                ? options.publish
                : argv[2] === 'model_versioning_clean' && options.cleanWork !== undefined
                  ? options.cleanWork
                  : argv[2] === 'verification_database_ping' && options.ping !== undefined
                    ? options.ping
                    : toolAnswers[argv[2] as string];
        if (answer === undefined) {
          return { exitCode: 3, stdout: '', stderr: `инструмент неизвестен: ${argv[2]}\n` };
        }
        return typeof answer === 'function' ? answer() : answer;
      }
      if (argv[1] === 'deliver') {
        harness.calls.push({ kind: 'deliver', args: JSON.parse(argv[2] as string) });
        return deliverRun;
      }
      if (argv[1] === 'inspect') {
        harness.calls.push({ kind: 'inspect', destination: argv[2] as string });
        return options.inspect ?? done(`${JSON.stringify({ destination: argv[2] })}\n`);
      }
      throw new Error(`неизвестная подкоманда моста: ${argv[1]}`);
    },
  };
  const artifact = {
    async markdown(id: string, text = ''): Promise<void> {
      harness.markdowns.push({ id, text });
    },
    async file(id: string, path: string): Promise<void> {
      if (options.cardFails === true) {
        throw new Error(`файл не найден: ${path}`);
      }
      harness.cards.push({ id, path });
    },
    table(): void {},
  };
  const agent = (name: string) => ({
    async ask<T>(prompt: string): Promise<T> {
      harness.prompts[name] = prompt;
      if (name === 'Аналитик') {
        return { changed: true, commands: ['node … call model_init {…}'], summary: 'Customer', refusal: '' } as T;
      }
      if (name === 'Стоп-знак 3') {
        return (options.verdict === 'rejected'
          ? { business: 'rejected', development: 'accepted', statements: ['Бизнес: отказал.', 'Разработка: приняла.'] }
          : { business: 'accepted', development: 'accepted', statements: ['Бизнес: принял.', 'Разработка: приняла.'] }) as T;
      }
      return { choice: 'continue', decider: 'human', feedback: '', amendedIntent: '' } as T;
    },
  });
  const run = new AsyncFunction('args', 'world', 'artifact', 'agent', 'phase', 'log', 'report', script);
  const report = (await run(
    { intent: 'Покупатель: имя.', model: MODEL, project: PROJECT, ...options.args },
    world,
    artifact,
    agent,
    () => {},
    () => {},
    () => {},
  )) as WorkflowReport;
  return { report, harness };
}

const deliveries = (harness: Harness): unknown[] => harness.calls.filter((call) => call.kind === 'deliver').map((call) => call.args);

/** Текст отчёта запуска — артефакт report. */
function reportText(harness: Harness): string {
  const found = harness.markdowns.filter((entry) => entry.id === 'report').at(-1);
  assert.notEqual(found, undefined, 'отчёт запуска опубликован');
  return found?.text ?? '';
}

/** Порядок обращений к мосту: вызов Инструмента — по имени, остальное — подкоманда. */
function callSequence(harness: Harness): string[] {
  return harness.calls.map((call) => (call.kind === 'call' ? call.tool : call.kind));
}

/** Полный порядок принятого пути — от осмотра назначения до доставки последним шагом. */
const ACCEPTED_SEQUENCE = [
  'inspect',
  'verification_database_ping',
  'model_versioning_open',
  'model_check',
  'read_draft',
  'model_versioning_save',
  'model_apply_data_output',
  'read_apply_data',
  'model_versioning_save',
  'verification_database_prepare',
  'model_apply_data_check',
  'verification_database_apply',
  'model_db_verify',
  'model_db_verify',
  'model_db_verify',
  'model_db_verify',
  'model_versioning_publish',
  'verification_database_clean',
  'model_versioning_clean',
  'deliver',
];

test('Принято: публикация, очистки, доставка последним шагом; Версия опубликована и Комплект доставлен — отчёт называет вид, сумму манифеста и ссылку', async () => {
  const { report, harness } = await runWorkflow();
  assert.ok(report.conclusion.startsWith('Изменение модели принято.'), report.conclusion);
  assert.match(report.conclusion, /Версия модели проекта experience \(сумма манифеста a{64}\) опубликована в S3/);
  assert.match(report.conclusion, /доставлены в models\/experience/);
  assert.deepEqual(report.delivery, { destination: 'models/experience', delivered: true, model: 3, kit: 7, reason: '' });
  assert.deepEqual(report.findings, []);

  // Каталог назначения по умолчанию — models/<project>; осматривается первым, до всякой работы.
  assert.deepEqual(callSequence(harness), ACCEPTED_SEQUENCE);
  assert.deepEqual(harness.calls[0], { kind: 'inspect', destination: 'models/experience' });
  // Доставка — одна, по ссылке из ответа публикации; после неё ни одного Инструмента.
  assert.deepEqual(deliveries(harness), [{ reference: REFERENCE, destination: 'models/experience' }]);
  assert.equal(harness.calls.at(-1)?.kind, 'deliver', 'доставка — последний шаг запуска');
  // Открытие — с проектом-потребителем и именем модели; путь из ответа процесс
  // передаёт всем Инструментам.
  assert.deepEqual((harness.calls[2] as { args: unknown }).args, { project: PROJECT, model: MODEL });
  // Карточка черновика — по пути файла модели, построенному из аргументов
  // запуска (задача 6.2 изменения apply-data-per-project): дефисы — подчёркивания,
  // поиска по суффиксу нет; отчёт не называет черновик не найденным.
  const draftCard = harness.markdowns.find((entry) => entry.id === 'draft');
  assert.ok(draftCard !== undefined, 'карточка черновика опубликована');
  assert.match(draftCard.text, new RegExp(`## ${WORK_DIR.replaceAll('.', '\\.')}/proto/experience/orders/v1/orders\\.proto`));
  assert.equal(report.notCovered.some((line) => line.includes('черновик не найден')), false, 'отчёт не называет черновик не найденным');
  const projectArgs = harness.calls
    .filter((call): call is { kind: 'call'; tool: string; args: Record<string, unknown> } => call.kind === 'call')
    .filter((call) => call.tool !== 'model_versioning_open')
    .filter((call) => typeof call.args.project === 'string')
    .map((call) => call.args.project);
  assert.ok(projectArgs.length >= 10, `ожиданы вызовы с project, собрано: ${projectArgs.length}`);
  assert.deepEqual([...new Set(projectArgs)], [WORK_DIR], 'каждый Инструмент получил путь рабочего каталога');

  assert.ok(report.verified.includes('Открытие Изменения модели — инструмент model_versioning_open: код 0'));
  assert.ok(report.verified.includes('Запись черновика после Сверки 1 — инструмент model_versioning_save: код 0'));
  assert.ok(report.verified.includes('Запись черновика после вывода Данных наката — инструмент model_versioning_save: код 0'));
  assert.ok(report.verified.includes('Публикация Версии модели — инструмент model_versioning_publish: код 0'));
  assert.ok(report.verified.includes('Доставка в проект — мост deliver в models/experience: код 0'));
  assert.ok(report.notCovered.some((line) => line.startsWith('накат комплекта в настоящую базу данных — вне процесса')));

  // Отчёт называет модель, вид, публикацию суммой манифеста и очистку рабочего
  // каталога; у нового Изменения модели базовая Версия модели не называется.
  const text = reportText(harness);
  assert.match(text, /# Изменение модели принято/);
  assert.match(text, /Модель: orders\. Изменение модели: wo-1 — вид новое\./);
  assert.match(text, new RegExp(`Публикация: Версия модели проекта experience \\(сумма манифеста ${'a'.repeat(64)}\\) в S3; ссылка: ${REFERENCE_JSON}\\.`));
  assert.match(text, new RegExp(`Рабочий каталог запуска: ${WORK_DIR.replaceAll('.', '\\.')} — убран\\.`));
  assert.match(text, /Каталог назначения: models\/experience\./);
  assert.match(text, /сверены мостом с манифестом модели, процессом — с материалом стоп-знаков/);
  assert.deepEqual(harness.cards.filter((card) => card.path !== undefined), [
    { id: 'kit', path: 'models/experience/kit/README.md' },
  ]);
});

test('Изменённая модель и Новая модель: вид и базовая Версия модели — из ответа открытия, суммой манифеста — в пакете стоп-знака 3 и в отчёте', async () => {
  const changed = await runWorkflow({ open: openAnswer({ kind: 'changed', baseManifestSha256: BASE_SHA }) });
  assert.ok(changed.report.conclusion.startsWith('Изменение модели принято.'), changed.report.conclusion);
  assert.match(
    changed.harness.prompts['Стоп-знак 3'],
    /1\. Вид Изменения модели: изменённое; базовая Версия модели — сумма манифеста b{64}\. Идентификатор Изменения модели: wo-1\./,
  );
  assert.match(reportText(changed.harness), /Изменение модели: wo-1 — вид изменённое, базовая Версия модели — сумма манифеста b{64}\./);

  const fresh = await runWorkflow();
  assert.match(
    fresh.harness.prompts['Стоп-знак 3'],
    /1\. Вид Изменения модели: новое; у нового Изменения модели базовой Версии модели нет\. Идентификатор Изменения модели: wo-1\./,
  );
  assert.match(reportText(fresh.harness), /Изменение модели: wo-1 — вид новое\./);
  // Строка о непроверенных ветке и виде снята вместе с ветками.
  for (const run of [changed, fresh]) {
    assert.ok(run.report.notCovered.every((line) => !line.includes('вид черновика') && !line.includes('ветка')));
  }
});

test('Изменённое Изменение модели: пакет стоп-знака 2 называет сумму манифеста базовой Версии модели из ответа открытия', async () => {
  const changed = await runWorkflow({ open: openAnswer({ kind: 'changed', baseManifestSha256: BASE_SHA }) });
  assert.match(
    changed.harness.prompts['Стоп-знак 2'],
    /Изменённое Изменение модели: базовая Версия модели — сумма манифеста b{64}\. Выведены только дополнения к уже сгенерированному/,
  );
  // Номеров Версии модели в пакетах нет — только сумма.
  assert.doesNotMatch(changed.harness.prompts['Стоп-знак 2'], /базовая Версия модели \d/);
});

test('Имя проекта не задано — «Запуск не начался» с подсказкой аргумента, ни один Инструмент не вызван', async () => {
  const { report, harness } = await runWorkflow({ args: { project: undefined } });
  assert.ok(report.conclusion.startsWith('Запуск не начался:'), report.conclusion);
  assert.match(report.conclusion, /не задано имя проекта — передайте аргумент project: проект-потребитель в адресе S3 models\/<project>\//);
  assert.deepEqual(harness.calls, [], 'к мосту обращений нет');
  assert.equal(report.delivery.delivered, false);
  assert.equal(report.delivery.model, 0);
  assert.equal(report.delivery.kit, 0);
});

test('открытие отказало — «Запуск не начался» с причиной, формирования нет, рабочий каталог не открывался', async () => {
  const { report, harness } = await runWorkflow({
    open: { exitCode: 2, stdout: '', stderr: 'FORGE_S3_ACCESS_KEY не задана: ключи доступа к S3 приходят переменной окружения\n' },
  });
  assert.ok(report.conclusion.startsWith('Запуск не начался:'), report.conclusion);
  assert.match(report.conclusion, /FORGE_S3_ACCESS_KEY/);
  assert.deepEqual(callSequence(harness), ['inspect', 'verification_database_ping', 'model_versioning_open']);
  assert.ok(!callSequence(harness).includes('model_versioning_clean'), 'каталог не открывался — чистить нечего');
  assert.ok(!callSequence(harness).includes('model_check'), 'Инструменты формирования не вызывались');
  assert.match(reportText(harness), /# Запуск не начался/);
  assert.deepEqual(report.delivery, { destination: 'models/experience', delivered: false, model: 0, kit: 0, reason: '' });
});

test('назначение совпадает с рабочим каталогом или лежит внутри него — «Запуск не начался», каталог убран', async () => {
  for (const destination of [WORK_DIR, `${WORK_DIR}/models`, `${WORK_DIR}/models/experience`]) {
    const { report, harness } = await runWorkflow({ args: { destination } });
    assert.ok(report.conclusion.startsWith('Запуск не начался:'), `${destination}: ${report.conclusion}`);
    assert.match(report.conclusion, /совпадает с рабочим каталогом запуска или лежит внутри него/);
    assert.deepEqual(callSequence(harness), [
      'inspect',
      'verification_database_ping',
      'model_versioning_open',
      'model_versioning_clean',
    ]);
    const clean = harness.calls.at(-1);
    assert.ok(clean !== undefined && clean.kind === 'call' && clean.tool === 'model_versioning_clean');
    assert.deepEqual(clean.args, { project: WORK_DIR });
    assert.ok(!callSequence(harness).includes('model_check'), 'Инструменты формирования не вызывались');
    assert.deepEqual(report.delivery, { destination, delivered: false, model: 0, kit: 0, reason: '' });
  }
});

test('Проверочная база данных недоступна — «Запуск не начался», открытия нет', async () => {
  const { report, harness } = await runWorkflow({
    ping: { exitCode: 1, stdout: '', stderr: 'PostgreSQL не отвечает\n' },
  });
  assert.ok(report.conclusion.startsWith('Запуск не начался:'), report.conclusion);
  assert.match(report.conclusion, /Проверочная база данных недоступна/);
  assert.match(report.conclusion, /PostgreSQL не отвечает/);
  assert.deepEqual(callSequence(harness), ['inspect', 'verification_database_ping']);
});

test('запись черновика не удалась — «не доведено» с инструментом и причиной; рабочий каталог убран', async () => {
  const { report, harness } = await runWorkflow({
    save: { exitCode: 1, stdout: '', stderr: 'в рабочем каталоге нет записи: .tmp/model-work/wo-1\n' },
  });
  assert.ok(report.conclusion.startsWith('Изменение модели не доведено.'), report.conclusion);
  assert.match(report.conclusion, /инструмент model_versioning_save отказал/);
  assert.match(report.conclusion, /в рабочем каталоге нет записи/);
  // Первая запись — после Сверки 1 и read_draft; публикация и доставка не дошли.
  assert.deepEqual(callSequence(harness).slice(0, 6), [
    'inspect',
    'verification_database_ping',
    'model_versioning_open',
    'model_check',
    'read_draft',
    'model_versioning_save',
  ]);
  assert.ok(!callSequence(harness).includes('model_versioning_publish'));
  assert.ok(!callSequence(harness).includes('verification_database_prepare'), 'Проверочная база данных не тронута');
  assert.ok(!callSequence(harness).includes('verification_database_clean'));
  // Рабочий каталог убран при исходе «не доведено».
  assert.ok(callSequence(harness).includes('model_versioning_clean'));
  assert.equal(harness.calls.at(-1)?.kind, 'call', 'доставки не было');
});

test('публикация не удалась — «не доведено» с инструментом и причиной, назначения процесс не трогал', async () => {
  const { report, harness } = await runWorkflow({
    publish: { exitCode: 1, stdout: '', stderr: 'для публикации нет model/buf.yaml\n' },
  });
  assert.ok(report.conclusion.startsWith('Изменение модели не доведено.'), report.conclusion);
  assert.match(report.conclusion, /инструмент model_versioning_publish отказал/);
  assert.match(report.conclusion, /для публикации нет model\/buf\.yaml/);
  assert.deepEqual(deliveries(harness), []);
  assert.equal(report.delivery.reason, '', 'каталог назначения процесс не трогал');
  assert.ok(callSequence(harness).includes('model_versioning_clean'), 'рабочий каталог убран');
  // Очистки — до места отказа публикации, доставка не дошла.
  assert.ok(!callSequence(harness).includes('deliver'));

  const silent = await runWorkflow({ publish: done('не JSON') });
  assert.ok(silent.report.conclusion.startsWith('Изменение модели не доведено.'), silent.report.conclusion);
  assert.match(silent.report.conclusion, /публикация не назвала Версию модели и ссылку/);
});

test('доставка не удалась после публикации — «не доведено» с суммой манифеста Версии модели и ссылкой', async () => {
  for (const deliver of [
    { exitCode: 4, stdout: '', stderr: 'в назначении есть файлы, которые доставка не записывала: …\n  - kit/notes.txt — не из комплекта\n' },
    { exitCode: 3, stdout: '', stderr: 'S3 недоступен: http://127.0.0.1:9000 (ECONNREFUSED)\n' },
  ]) {
    const { report, harness } = await runWorkflow({ deliver });
    assert.ok(report.conclusion.startsWith('Изменение модели не доведено.'), `код ${deliver.exitCode}: ${report.conclusion}`);
    assert.match(report.conclusion, /Версия модели проекта experience \(сумма манифеста a{64}\), — но комплект не доставлен в models\/experience/);
    assert.match(report.conclusion, new RegExp(`по ссылке позже, без нового запуска: ${REFERENCE_JSON}`));
    assert.ok(report.verified.includes('Публикация Версии модели — инструмент model_versioning_publish: код 0'));
    assert.ok(report.verified.includes(`Доставка в проект — мост deliver в models/experience: код ${deliver.exitCode}`));
    // Публикация и очистки — до доставки; доставка — последний шаг.
    const sequence = callSequence(harness);
    assert.deepEqual(sequence.slice(sequence.indexOf('model_versioning_publish')), [
      'model_versioning_publish',
      'verification_database_clean',
      'model_versioning_clean',
      'deliver',
    ]);
    assert.match(reportText(harness), new RegExp(`Публикация: Версия модели проекта experience \\(сумма манифеста ${'a'.repeat(64)}\\) в S3; ссылка: ${REFERENCE_JSON}\\.`));
    assert.equal(report.delivery.delivered, false);
    assert.deepEqual([report.delivery.model, report.delivery.kit], [0, 0]);
    assert.equal(harness.cards.some((card) => card.id === 'kit'), false, 'карточка инструкции не опубликована');
  }
});

test('доставленное разошлось с показанным — «не доведено» с находкой и ссылкой', async () => {
  const altered = await runWorkflow({
    alter: (files) => files.map((file) => (file.path === 'model/proto/experience/orders/v1/orders.proto' ? { ...file, sha256: 'f'.repeat(64) } : file)),
  });
  assert.ok(altered.report.conclusion.startsWith('Изменение модели не доведено.'), altered.report.conclusion);
  assert.match(altered.report.conclusion, /разошлось с материалом стоп-знаков/);
  assert.deepEqual(
    altered.report.findings.map((finding) => [finding.what, finding.severity, finding.status]),
    [
      [
        'сумма доставленного файла не равна показанной: model/proto/experience/orders/v1/orders.proto',
        'high',
        'verified',
      ],
    ],
  );
  assert.equal(altered.report.delivery.delivered, false);
  assert.equal(altered.harness.cards.some((card) => card.id === 'kit'), false);

  const missing = await runWorkflow({
    alter: (files) => files.filter((file) => file.path !== 'kit/changelogs/root-changelog.xml'),
  });
  assert.ok(missing.report.conclusion.startsWith('Изменение модели не доведено.'), missing.report.conclusion);
  assert.deepEqual(
    missing.report.findings.map((finding) => finding.what),
    ['показанный файл не доставлен: kit/changelogs/root-changelog.xml'],
  );
  // Файлы комплекта без показанной суммы сверяет только мост — процесс их не сверяет.
  const kitOnly = await runWorkflow({
    alter: (files) => files.map((file) => (file.path === 'kit/README.md' ? { ...file, sha256: 'e'.repeat(64) } : file)),
  });
  assert.ok(kitOnly.report.conclusion.startsWith('Изменение модели принято.'), kitOnly.report.conclusion);
});

test('карточка инструкции не публикуется — «не доведено»', async () => {
  const { report } = await runWorkflow({ cardFails: true });
  assert.ok(report.conclusion.startsWith('Изменение модели не доведено.'), report.conclusion);
  assert.match(report.conclusion, /карточка инструкции комплекта не опубликована/);
  assert.equal(report.delivery.delivered, false);
  assert.equal(report.delivery.reason, 'карточка инструкции комплекта не опубликована');
});

test('мост завершился нулём без перечня файлов — «не доведено»', async () => {
  for (const stdout of ['не JSON', JSON.stringify({ files: 'не перечень' })]) {
    const { report } = await runWorkflow({ deliver: done(stdout) });
    assert.ok(report.conclusion.startsWith('Изменение модели не доведено.'), report.conclusion);
    assert.match(report.conclusion, /не напечатал перечень доставленных файлов/);
    assert.equal(report.delivery.delivered, false);
  }
});

test('изменение отклонено — назначения не касается, обе очистки прошли', async () => {
  const { report, harness } = await runWorkflow({ verdict: 'rejected' });
  assert.ok(report.conclusion.startsWith('Изменение модели отклонено.'), report.conclusion);
  assert.deepEqual(deliveries(harness), []);
  assert.deepEqual(report.delivery, { destination: 'models/experience', delivered: false, model: 0, kit: 0, reason: '' });
  assert.equal(harness.cards.some((card) => card.id === 'kit'), false);
  // Проверочная база данных была тронута — обе очистки в конце запуска.
  const sequence = callSequence(harness);
  assert.deepEqual(sequence.slice(sequence.indexOf('verification_database_clean')), [
    'verification_database_clean',
    'model_versioning_clean',
  ]);
  assert.match(reportText(harness), new RegExp(`Рабочий каталог запуска: ${WORK_DIR.replaceAll('.', '\\.')} — убран\\.`));
});

test('очистка рабочего каталога не удалась — исход не меняет, причина в отчёте', async () => {
  const { report, harness } = await runWorkflow({
    cleanWork: { exitCode: 1, stdout: '', stderr: 'в рабочем каталоге нет записи\n' },
  });
  assert.ok(report.conclusion.startsWith('Изменение модели принято.'), report.conclusion);
  assert.ok(report.notCovered.some((line) => line.startsWith('рабочий каталог запуска не убран')));
  assert.match(reportText(harness), new RegExp(`Рабочий каталог запуска: ${WORK_DIR.replaceAll('.', '\\.')} — не убран: причина — в разделе «Что не проверено»`));
  assert.deepEqual(report.delivery, { destination: 'models/experience', delivered: true, model: 3, kit: 7, reason: '' });
  assert.ok(harness.calls.some((call) => call.kind === 'call' && call.tool === 'model_versioning_clean'));
});

test('без Намерения или имени модели и с назначением вне рабочего каталога — «Запуск не начался», мост не запускался', async () => {
  for (const args of [
    { destination: '../x' },
    { destination: 'models/../../x' },
    { destination: '/home/user/x' },
    { intent: '', model: 'orders' },
    { intent: 'Покупатель: имя.', model: '' },
    { intent: '', model: '' },
  ]) {
    const { report, harness } = await runWorkflow({ args });
    assert.ok(report.conclusion.startsWith('Запуск не начался:'), JSON.stringify(args));
    assert.deepEqual(harness.calls, [], 'мост не запускался');
    assert.equal(harness.cards.some((card) => card.id === 'kit'), false);
  }
});

test('назначение — корень модуля buf: «Запуск не начался», ни один Инструмент не вызван', async () => {
  const moduleRoot = {
    exitCode: 4,
    stdout: '',
    stderr: 'назначение не подходит для доставки:\n  - в назначении models/experience лежит buf.yaml — это корень модуля buf: вложенный модуль model/ попал бы в его сборку; задайте другой destination\n',
  };
  const { report, harness } = await runWorkflow({ inspect: moduleRoot });
  assert.ok(report.conclusion.startsWith('Запуск не начался:'), report.conclusion);
  assert.match(report.conclusion, /назначение не подходит для доставки:\n {2}- в назначении models\/experience лежит buf\.yaml — это корень модуля buf/);
  assert.deepEqual(harness.calls, [{ kind: 'inspect', destination: 'models/experience' }], 'ни одного Инструмента, только осмотр назначения');
  assert.deepEqual(report.delivery, { destination: 'models/experience', delivered: false, model: 0, kit: 0, reason: '' });
});

test('заданное назначение — без пустых сегментов; ссылка идёт в доставку', async () => {
  const explicit = await runWorkflow({ args: { destination: 'delivery/./v1/' } });
  assert.equal(explicit.report.delivery.destination, 'delivery/v1');
  assert.deepEqual(deliveries(explicit.harness), [{ reference: REFERENCE, destination: 'delivery/v1' }]);
  assert.deepEqual(explicit.harness.cards.filter((card) => card.path !== undefined), [
    { id: 'kit', path: 'delivery/v1/kit/README.md' },
  ]);
  assert.deepEqual(callSequence(explicit.harness)[0], 'inspect');
});
