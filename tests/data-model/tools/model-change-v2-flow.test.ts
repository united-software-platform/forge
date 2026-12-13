// Задача 4.5 изменения model-change-delivery: поведение процесса на заглушках
// фасада. Тело model-change-v2.dwf.ts транслируется TypeScript в JavaScript и
// выполняется как асинхронная функция с заглушками глобальных имён процесса:
// world.run отвечает заготовками моста, субагенты — заготовками решений.
// Проверяется, что исход «принято» ставится только при доставленном и сверенном
// комплекте, а каталог назначения процесс трогает только после принятия.
// Настоящий компилятор и настоящий мост — вне этой проверки: их покрывают
// контрактный тест процесса и тесты моста.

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
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...sources: string[]
) => (...values: unknown[]) => Promise<unknown>;

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function shown(path: string, content: string): ShownFile {
  return { path, size: Buffer.byteLength(content, 'utf8'), sha256: sha256(content), content };
}

/** Материал, который инструменты чтения показывают на стоп-знаках. */
const draftFiles: ShownFile[] = [
  shown('buf.yaml', 'version: v2\n'),
  shown('forge.yaml', 'package: forge.example\n'),
  shown('proto/forge/example/model.proto', 'syntax = "proto3";\n\nmessage Customer {\n}\n'),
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

/** Ответы Инструментов — все шаги проходят до принятия. */
const toolAnswers: Record<string, () => ToolRun> = {
  verification_database_ping: () => done('Проверочная база данных доступна.'),
  model_check: () => done('Нарушений нет.'),
  read_draft: () => listing(draftFiles),
  model_apply_data_output: () => done('записан apply-data/changelogs/root-changelog.xml'),
  read_apply_data: () => listing(applyFiles),
  verification_database_prepare: () => done(''),
  model_apply_data_check: () => done('Данные наката применимы.'),
  verification_database_apply: () => done(''),
  model_db_verify: () => done('Модель из базы данных равна черновику.'),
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
  /** Карточка файла не публикуется. */
  cardFails?: boolean;
}

/** Один запуск процесса на заглушках: отчёт и журнал обращений к мосту. */
async function runWorkflow(options: RunOptions = {}): Promise<{ report: WorkflowReport; harness: Harness }> {
  const harness: Harness = { calls: [], cards: [] };
  const deliverRun: ToolRun =
    options.deliver ??
    done(`${JSON.stringify({ destination: '', files: (options.alter ?? ((files) => files))(deliveredFiles()), removed: [] })}\n`);

  const world = {
    async run(command: string, argv: readonly string[]): Promise<ToolRun> {
      assert.equal(command, 'node', 'процесс запускает только node');
      assert.equal(argv[0], bridgeArgv0, 'процесс запускает только мост-файл');
      if (argv[1] === 'call') {
        harness.calls.push({ kind: 'call', tool: argv[2] as string, args: JSON.parse(argv[3] as string) });
        const answer = toolAnswers[argv[2] as string];
        if (answer === undefined) {
          return { exitCode: 3, stdout: '', stderr: `инструмент неизвестен: ${argv[2]}\n` };
        }
        return answer();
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
    async markdown(id: string): Promise<void> {
      harness.cards.push({ id });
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
    async ask<T>(): Promise<T> {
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
    { intent: 'Покупатель: имя.', ...options.args },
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

test('принято — только после доставки: комплект доставлен и сверен с показанным материалом', async () => {
  const { report, harness } = await runWorkflow();
  assert.ok(report.conclusion.startsWith('Изменение модели принято.'), report.conclusion);
  assert.match(report.conclusion, /доставлены в models\/model-change/);
  assert.deepEqual(report.delivery, { destination: 'models/model-change', delivered: true, model: 4, kit: 7, reason: '' });
  assert.deepEqual(report.findings, []);

  // Назначение по умолчанию — models/<последний сегмент project>; проект — как задан.
  assert.deepEqual(deliveries(harness), [{ project: '.tmp/model-change', destination: 'models/model-change' }]);
  // Назначение осматривается до всякой работы — первым обращением к мосту.
  assert.deepEqual(harness.calls[0], { kind: 'inspect', destination: 'models/model-change' });
  // Доставка — одна, после повторной Сверки 3 и перед очисткой Проверочной базы данных.
  const at = harness.calls.findIndex((call) => call.kind === 'deliver');
  assert.ok(at > 0, 'доставка вызвана');
  assert.deepEqual(
    harness.calls.slice(at - 2, at + 2).map((call) => (call.kind === 'call' ? call.tool : call.kind)),
    ['model_db_verify', 'model_db_verify', 'deliver', 'verification_database_clean'],
  );
  assert.equal(harness.calls.at(-1)?.kind, 'call', 'после доставки процесс к назначению не возвращается');
  assert.ok(report.verified.includes('Доставка в проект — мост deliver в models/model-change: код 0'));
  assert.ok(report.notCovered.some((line) => line.startsWith('накат комплекта в настоящую базу данных — вне процесса')));
  assert.deepEqual(harness.cards.filter((card) => card.path !== undefined), [
    { id: 'kit', path: 'models/model-change/kit/README.md' },
  ]);
});

test('назначение — последний сегмент project, если destination не задан; заданный — без пустых сегментов', async () => {
  const byProject = await runWorkflow({ args: { project: 'models/orders/' } });
  assert.equal(byProject.report.delivery.destination, 'models/orders');
  assert.deepEqual(deliveries(byProject.harness), [{ project: 'models/orders', destination: 'models/orders' }]);
  assert.deepEqual(byProject.harness.cards.filter((card) => card.path !== undefined), [
    { id: 'kit', path: 'models/orders/kit/README.md' },
  ]);

  const explicit = await runWorkflow({ args: { project: 'models/orders', destination: 'delivery/./v1/' } });
  assert.equal(explicit.report.delivery.destination, 'delivery/v1');
  assert.deepEqual(deliveries(explicit.harness), [{ project: 'models/orders', destination: 'delivery/v1' }]);
});

test('доставка не удалась — «не доведено» с кодом и причиной, карточки нет', async () => {
  for (const deliver of [
    { exitCode: 4, stdout: '', stderr: 'в назначении есть файлы, которые доставка не записывала: …\n  - kit/notes.txt — не из комплекта\n' },
    { exitCode: 3, stdout: '', stderr: 'обращение к серверу Инструментов по адресу …: соединение отклонено\n' },
    { exitCode: 1, stdout: '', stderr: 'Данные наката неполны: нет changelogs/root-changelog.xml\n' },
  ]) {
    const { report, harness } = await runWorkflow({ deliver });
    assert.ok(report.conclusion.startsWith('Изменение модели не доведено.'), `код ${deliver.exitCode}: ${report.conclusion}`);
    assert.match(report.conclusion, new RegExp(`не доставлены в models\\/model-change — код ${deliver.exitCode}`));
    assert.equal(deliver.stderr.trim().split('\n')[0], report.conclusion.split('\n')[0].split(`код ${deliver.exitCode}: `)[1], 'причина — из вывода моста');
    assert.equal(report.delivery.delivered, false);
    assert.deepEqual([report.delivery.model, report.delivery.kit], [0, 0]);
    assert.ok(report.verified.includes(`Доставка в проект — мост deliver в models/model-change: код ${deliver.exitCode}`));
    assert.equal(harness.cards.some((card) => card.id === 'kit'), false, 'карточка инструкции не опубликована');
  }
});

test('доставленное разошлось с показанным — «не доведено» с находкой, карточки нет', async () => {
  const altered = await runWorkflow({
    alter: (files) => files.map((file) => (file.path === 'model/proto/forge/example/model.proto' ? { ...file, sha256: 'f'.repeat(64) } : file)),
  });
  assert.ok(altered.report.conclusion.startsWith('Изменение модели не доведено.'), altered.report.conclusion);
  assert.match(altered.report.conclusion, /приняли изменение по другому материалу/);
  assert.deepEqual(
    altered.report.findings.map((finding) => [finding.what, finding.severity, finding.status]),
    [
      [
        'сумма доставленного файла не равна показанной: model/proto/forge/example/model.proto',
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

test('изменение отклонено — каталог назначения процесс не трогал', async () => {
  const { report, harness } = await runWorkflow({ verdict: 'rejected' });
  assert.ok(report.conclusion.startsWith('Изменение модели отклонено.'), report.conclusion);
  assert.deepEqual(deliveries(harness), []);
  assert.deepEqual(report.delivery, { destination: 'models/model-change', delivered: false, model: 0, kit: 0, reason: '' });
  assert.equal(harness.cards.some((card) => card.id === 'kit'), false);
});

test('назначение вне рабочего каталога и отсутствие Намерения — «Запуск не начался», мост не запускался', async () => {
  for (const args of [{ destination: '../x' }, { destination: 'models/../../x' }, { destination: '/home/user/x' }, {}]) {
    const { report, harness } = await runWorkflow({ args: args.destination === undefined ? { intent: '' } : args });
    assert.ok(report.conclusion.startsWith('Запуск не начался:'), report.conclusion);
    assert.deepEqual(harness.calls, []);
    assert.equal(harness.cards.some((card) => card.id === 'kit'), false);
  }
});

test('назначение — корень модуля buf: «Запуск не начался», ни один Инструмент не вызван', async () => {
  // Запуск в forge с проектом models/<имя>: умолчание назначения равно самому проекту.
  const moduleRoot = {
    exitCode: 4,
    stdout: '',
    stderr: 'назначение не подходит для доставки:\n  - в назначении models/orders лежит buf.yaml — это корень модуля buf: вложенный модуль model/ попал бы в его сборку; задайте другой destination\n',
  };
  const { report, harness } = await runWorkflow({ args: { project: 'models/orders' }, inspect: moduleRoot });
  assert.ok(report.conclusion.startsWith('Запуск не начался:'), report.conclusion);
  assert.match(report.conclusion, /назначение не подходит для доставки:\n {2}- в назначении models\/orders лежит buf\.yaml — это корень модуля buf/);
  assert.deepEqual(harness.calls, [{ kind: 'inspect', destination: 'models/orders' }], 'ни одного Инструмента, только осмотр назначения');
  assert.deepEqual(report.delivery, { destination: 'models/orders', delivered: false, model: 0, kit: 0, reason: '' });
});
