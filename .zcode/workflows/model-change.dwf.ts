/* zcode-workflow
description: "Рабочий процесс изменения модели forge: от Намерения до схемы в
  Проверочной базе данных — формирование черновика, три Сверки, Накат,
  стоп-знаки, согласование."
whenToUse: Когда нужно провести Изменение модели данных от Намерения до схемы в
  Проверочной базе данных по шагам ADR docs/adr/model-change-workflow.md.
args:
  intent:
    type: string
    description: Намерение — что нужно получить от Модели данных, свободным текстом.
    required: true
  project:
    type: string
    description: Каталог моделируемого проекта внутри workspace, относительный путь.
    default: .tmp/model-change
  package:
    type: string
    description: Пакет proto для init новой модели; пусто — пакет выбирает Аналитик.
    default: ""
  database:
    type: string
    description: "Имя базы данных Проверочной базы данных в PostgreSQL:
      forge_verification или forge_verification_<суффикс>."
    default: forge_verification
  index_prefix:
    type: string
    description: "Префикс индексов Проверочной базы данных в OpenSearch:
      forge_verification_ или forge_verification_<суффикс>_."
    default: forge_verification_
  max_attempts:
    type: number
    description: "Предел i гейта: номер попытки не больше i, автоматических
      доработок — не более i−1."
    default: 3
  insecure_tls:
    type: boolean
    description: Отключить проверку сертификата OpenSearch — для самоподписанного
      сертификата служб окружения; исключение из решения 15 ADR о Сверке,
      согласие вызвавшего.
    default: false
*/

// Рабочий процесс изменения модели (model-change) — от Намерения до схемы
// в Проверочной базе данных, по шагам решения docs/adr/model-change-workflow.md.
//
// Что чем выполняется:
// - формирование черновика — субагент «Аналитик» командами Инструмента формирования
//   по контракту Инструмента из своего задания;
// - Сверка 1, вывод данных наката, Сверка 3 — Инструменты forge, детерминированные гейты;
// - подготовка Проверочной базы данных, Сверка 2, Накат и очистка — вспомогательный
//   сценарий model-change.step2.ts: Инструмента шага 2 пока нет;
// - стоп-знаки — субагенты-посредники: решение процесс получает от вызвавшего
//   через эскалацию (инструмент субагента `escalate`), на третьем — от людей.
//
// Ограничения первой версии:
// - только новый черновик: изменённому нужна разница с базовой версией — её нет;
// - слияние в main — вне запуска, по явной команде оператора;
// - один запуск на workspace одновременно: база и префикс Проверочной базы данных общие;
// - команды процесс запускает напрямую, без оболочки и её профиля: node, git и шимы mise
//   должны быть в PATH самого ZCode — через шимы Инструменты получают окружение и секреты;
// - пауза пережила сеанс — запускайте заново, а не возобновляйте старый запуск:
//   возобновление подставляет записанные результаты подготовки, Наката и Сверки 3,
//   и решение окажется не на свежем результате;
// - остановленный запуск не гарантирует очистки: Проверочную базу данных очистит
//   подготовка следующего запуска.

/** Что сделал Аналитик на формировании — материал отчёта запуска. */
interface FormationResult {
  /** True — черновик изменён командами в этот раз; false — по Намерению добавить нечего. */
  changed: boolean;
  /** Команды Инструмента формирования, выполненные в этот раз, по одной в строке, в порядке вызова; их видит вызвавший. */
  commands: string[];
  /** Что добавлено или изменено в черновике в этот раз и как это следует из Намерения; до 10 строк. */
  summary: string;
  /** Почему черновик не сформирован: задание нельзя выполнить командами или оно противоречит само себе; пусто, если отказа не было. */
  refusal: string;
}

/** Ответ вызвавшего на стоп-знаке 1 или 2 — как получен через эскалацию. */
interface StopDecision {
  /** «continue» — продолжить; «rework» — доработать; «stop» — прекратить запуск; «stop» и тогда, когда ответа нет. */
  choice: "continue" | "rework" | "stop";
  /** Кто ответил — по первым словам ответа: «human» — «отвечает человек»; «agent» — «отвечает агент» или слов не было; «nobody» — ответа нет. */
  decider: "human" | "agent" | "nobody";
  /** Что изменить в черновике — сказанное вызвавшим; обязательно при choice «rework», иначе пустая строка. */
  feedback: string;
  /** Намерение целиком в новой редакции — если тот, кто его задал, переформулировал; оно заменит прежнее. Пусто — Намерение прежнее. */
  amendedIntent: string;
}

/** Решение людей на стоп-знаке 3 — по стороне; вердикт вычисляет сценарий. */
interface PartyVerdict {
  /** «accepted» — Бизнес принял; «rejected» — отказал; «unknown» — решения нет или оно не получено. */
  business: "accepted" | "rejected" | "unknown";
  /** «accepted» — Разработка приняла; «rejected» — отказала; «unknown» — решения нет или оно не получено. */
  development: "accepted" | "rejected" | "unknown";
  /** Дословно из ответа: кто и что решил, — по строке на сторону. */
  statements: string[];
}

/** Одна строка хода запуска — попытка, этап и его результат. */
interface StepRecord {
  /** Номер попытки: 1 — исходный проход, автоматическая доработка начинает следующую. */
  attempt: number;
  /** Этап, к которому относится результат. */
  stage: string;
  /** Результат этапа одной строкой. */
  result: string;
}

/** То, на что пользователь будет опираться как на факт. */
interface Finding {
  /** Куда приходится находка: цель и попытка Сверки 3. */
  where: string;
  /** Одно предложение: что найдено. */
  what: string;
  /** Чем показано: команда и код выхода. */
  evidence: string;
  /** «verified» — решено командой; «unconfirmed» — не подтверждено. */
  status: "verified" | "unconfirmed";
  /** Насколько важно: «high» — результат нельзя принимать. */
  severity: "low" | "medium" | "high";
}

/** Итог запуска — главному агенту. */
interface WorkflowReport {
  /** Две-три предложения: чем закончился запуск и почему. */
  conclusion: string;
  findings: Finding[];
  /** Что решило исход: по одной строке на проверку — команда и её последний код выхода. */
  verified: string[];
  /** Что запуск не проверил и почему. */
  notCovered: string[];
}

function argText(name: string, fallback: string): string {
  const value = args[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

function argCount(name: string, fallback: number): number {
  const value = args[name];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function argFlag(name: string): boolean {
  return args[name] === true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Подсказка к сбою запуска команды: у процесса ZCode другой PATH, чем у оболочки с профилем. */
function spawnHint(message: string): string {
  const commandMissing = message.includes("did not run to completion") && message.includes("ENOENT");
  return commandMissing
    ? "\nКоманда не найдена по PATH процесса ZCode — он не читает профиль оболочки. Рабочему процессу нужны в этом PATH node, git и шимы mise: так Инструменты получают окружение и секреты."
    : "";
}

/** Хвост текста — для передачи вывода команд в задания субагентов. */
function tail(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(trimmed.length - limit)}`;
}

/** Число с существительным в родительном падеже: 1 попытка, 2 попытки, 5 попыток. */
function count(forms: [string, string, string], number: number): string {
  const mod10 = number % 10;
  const mod100 = number % 100;
  const form = mod10 === 1 && mod100 !== 11 ? 0 : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 1 : 2;
  return `${number} ${forms[form]}`;
}

const project = argText("project", ".tmp/model-change").replace(/\/+$/, "");
const originalIntent = argText("intent", "");
const packageName = argText("package", "");
const database = argText("database", "forge_verification");
const indexPrefix = argText("index_prefix", "forge_verification_");
const maxAttempts = argCount("max_attempts", 3);
const insecureTls = argFlag("insecure_tls");

const FORMATION_CLI = "src/data-model/data-modeling/cli.ts";
const APPLY_DATA_CLI = "src/data-model/apply/cli.ts";
const VERIFICATION_CLI = "src/data-model/verification/cli.ts";
const STEP2_CLI = ".zcode/workflows/model-change.step2.ts";

// Общие аргументы сценария шага 2: координаты Проверочной базы данных и согласие
// на исключение по сертификату, если вызвавший его дал.
const tlsArgs: string[] = insecureTls ? ["--insecure-tls"] : [];
const targetArgs: string[] = ["--database", database, "--index-prefix", indexPrefix, ...tlsArgs];
// Сверка 3 по цели opensearch — с отключенной проверкой сертификата или без неё.
const opensearchArgs: string[] = [VERIFICATION_CLI, project, "--target", "opensearch", "--index-prefix", indexPrefix];

// Потолок проходов: доработки по решению человека попытки не считают.
const ROUND_CAP = 12;
// Потолок числа строк расхождений одной Сверки 3 в отчёте.
const FINDING_CAP = 20;
// Liquibase запускает JVM и идёт к базе — запас по времени больше умолчания.
const LIQUIBASE_TIMEOUT_MS = 600_000;

const setupProblems: string[] = [];
if (originalIntent === "") {
  setupProblems.push("не задано Намерение — передайте аргумент intent: что нужно получить от Модели данных.");
}
if (project === "" || project.startsWith("/") || project.split("/").includes("..")) {
  setupProblems.push(`каталог проекта должен быть путём внутри workspace — получено: ${project}`);
}
if (setupProblems.length > 0) {
  const blocked: WorkflowReport = {
    conclusion: `Запуск не начался: ${setupProblems.join(" ")}`,
    findings: [],
    verified: [],
    notCovered: ["всё: запуск остановлен на разборе аргументов"],
  };
  await artifact.markdown("report", `# Запуск не начался\n\n${blocked.conclusion}\n`, {
    title: "Отчёт запуска",
    primary: true,
  });
  return blocked;
}

// Намерение меняет только тот, кто его задал, — на стоп-знаке 1, в том же запуске.
let intent: string = originalIntent;

// Роль Аналитика: что он решает сам, а что решает за него Инструмент.
const ANALYST_ROLE =
  "Ты — LLM-агент в роли Аналитика в forge: по Намерению строишь черновик Модели данных — " +
  "proto-модуль моделируемого проекта. Что добавить решаешь ты в пределах Намерения; как оно записано " +
  "решает Инструмент формирования. Черновик меняешь только его командами — по контракту ниже. " +
  "Команды выполняй из корня workspace, передавая каталог проекта аргументом; каталог не меняй. " +
  "Файлы proto руками не правишь и других файлов не создаёшь: черновик целиком остаётся записанным Инструментом. " +
  "Git не трогаешь: веток не создаёшь, ничего не коммитишь. " +
  "Если команда отказала — читай причину в её выводе и исправляй вызов, а не Намерение. " +
  "Если задание нельзя выполнить командами или оно противоречит само себе, " +
  "ничего не меняй и скажи об этом прямо, а не обходи.";

// Контракт Инструмента формирования для задания Аналитика — выписка из docs/reference.md
// («Формирование модели») и спеки model-formation: меняться должен вместе с ними.
// Кроме справочника — то, что по нему не видно: порядок команд, расшифровка отказов и граница
// Инструмента. Команды и коды примера проверены запуском 2026-12-09.
const examplePackage = packageName === "" ? "forge.example" : packageName;
const FORMATION_TOOL_CONTRACT = [
  "КОНТРАКТ ИНСТРУМЕНТА ФОРМИРОВАНИЯ — полный: работай по нему.",
  "",
  "ВЫЗОВ. Одна команда — один запуск из корня workspace; каталог проекта — первый аргумент:",
  `  node ${FORMATION_CLI} ${project} <команда> [аргументы]`,
  "  Флаги — только названные здесь. Справки у Инструмента нет: help и --help дают код 2.",
  "",
  "ПОРЯДОК — сначала то, на что ссылаются:",
  "  1. init <пакет> — один раз, только пока в проекте нет ни buf.yaml, ни proto/; несуществующий каталог создаст сам.",
  "     Пакет — из задания; не задан — forge.<имя проекта>: сегменты латиницей через точку, без дефисов.",
  "  2. add-enum <Перечисление> <ЗНАЧЕНИЕ>... — по команде на перечисление; значений не меньше одного.",
  "  3. add-entity <Сущность> — по команде на Сущность. Идентификатор id Инструмент пишет сам.",
  "  4. add-attribute <Сущность> <имя>:<тип> [--optional] — по команде на Атрибут; без --optional Атрибут обязательный.",
  "     add-enum-value <Перечисление> <ЗНАЧЕНИЕ> — значение в существующее перечисление.",
  "  5. check — Сверка 1; черновик готов, когда ответ «Нарушений нет.»",
  "Сущность или перечисление добавляются раньше Атрибута, который называет их типом. " +
    "Самоссылка допустима: add-entity Category, затем add-attribute Category parent:Category --optional.",
  "",
  "ТИПЫ — закрытый словарь, других нет: string, int32, int64, float, double, bool, bytes, " +
    "Timestamp (дата и время), Date (дата), имя существующего перечисления, имя существующей Сущности — ссылка на неё. " +
    "Списков, map, вложенных структур, json и jsonb, datetime, uint* в словаре нет.",
  "",
  "ИМЕНА — латиницей. Сущность и перечисление — PascalCase (Project, OrderStatus); Атрибут — snake_case (customer, created_at); " +
    "значение перечисления — верхним регистром через подчёркивание, без префикса (NEW, IN_PROGRESS): префикс ORDER_STATUS_ добавит Инструмент. " +
    "Timestamp и Date — обозначения типов, именами не станут. " +
    "Слова Намерения переводи английскими словами: Проект → Project, Категория → Category. " +
    "Транслитерация (Proekt, Pokupatel) проходит проверку Инструмента, но даёт неверные имена.",
  "",
  "КОД ВЫХОДА — по нему следующее действие:",
  "  0 — выполнено: stdout называет записанный файл и элемент («записан proto/…/model.proto: Customer.name — номер 2»). Следующая команда.",
  "  1 — отказ: причина в stderr, ничего не записано. Читай причину так:",
  "      «тип вне словаря: <Имя>», где <Имя> — твоя Сущность или перечисление: их ещё нет в черновике — добавь их командой шага 2 или 3 и повтори Атрибут;",
  "      «Сущности <Имя> нет в черновике» — сначала add-entity;",
  "      «…уже есть» или «имя занято» — элемент создан раньше: пропускай и иди дальше;",
  "      «модуль уже есть» — init сделан раньше: продолжай без init;",
  "      «вне правила» — приведи имя к правилу выше.",
  "  2 — вызов не разобран или окружение: неизвестная команда, Атрибут не в виде <имя>:<тип>, лишний флаг, " +
    "add-enum без значений, buf не найден. Сверь вызов с контрактом; если buf недоступен — верни refusal.",
  "",
  "ГРАНИЦА ИНСТРУМЕНТА — команды только добавляют. Удалить, переименовать или изменить существующее, " +
    "ввести ограничение (уникальность, проверка) или тип вне словаря Инструмент не может: попытка — отказ " +
    "с кодом 2 «команда не задана или неизвестна» или кодом 1 «тип вне словаря». " +
    "Намерению или доработке нужно невыразимое — черновик оставь как есть и верни refusal: что именно невыразимо, " +
    "какой словарный вариант передаёт тот же смысл и что нужно от вызвавшего.",
  "",
  `ЧЕРНОВИК — состояние смотри в файлах проекта: ${project}/buf.yaml — модуль создан; ${project}/proto/**/model.proto — Сущности, Атрибуты, перечисления. ` +
    "В доработке добавляй только недостающее.",
  "",
  "ПРИМЕР — образец записи команд для другого Намерения; команды этого запуска — свои, по Намерению задания. " +
    "<проект> — каталог проекта из задания. Намерение примера: «Покупатель: имя, дата рождения, заметка. " +
    "Заказ: Покупатель, статус (новое, оплачено, отменено), заметка, время создания. Категория: родительская Категория».",
  "  Новая модель начинается с init, пакет из задания:",
  `  node ${FORMATION_CLI} <проект> init ${examplePackage}`,
  "  далее:",
  `  node ${FORMATION_CLI} <проект> add-enum OrderStatus NEW PAID`,
  `  node ${FORMATION_CLI} <проект> add-entity Customer`,
  `  node ${FORMATION_CLI} <проект> add-entity Order`,
  `  node ${FORMATION_CLI} <проект> add-entity Category`,
  `  node ${FORMATION_CLI} <проект> add-attribute Customer name:string`,
  `  node ${FORMATION_CLI} <проект> add-attribute Customer birth_date:Date`,
  `  node ${FORMATION_CLI} <проект> add-attribute Customer note:string --optional`,
  `  node ${FORMATION_CLI} <проект> add-attribute Order customer:Customer`,
  `  node ${FORMATION_CLI} <проект> add-attribute Order status:OrderStatus`,
  `  node ${FORMATION_CLI} <проект> add-attribute Order note:string --optional`,
  `  node ${FORMATION_CLI} <проект> add-attribute Order created_at:Timestamp`,
  `  node ${FORMATION_CLI} <проект> add-attribute Category parent:Category --optional`,
  `  node ${FORMATION_CLI} <проект> add-enum-value OrderStatus CANCELLED`,
  `  node ${FORMATION_CLI} <проект> check`,
  "Инструмент запишет: перечисление OrderStatus — ORDER_STATUS_UNSPECIFIED, NEW, PAID, CANCELLED; Сущности " +
    "Customer (id, name, birth_date, note), Order (id, customer типа CustomerId, status, note, created_at), " +
    "Category (id, parent типа CategoryId). Заметка и родительская Категория — необязательные.",
].join("\n");

const ANALYST_PERSONA = [ANALYST_ROLE, "", FORMATION_TOOL_CONTRACT].join("\n");

const STOP_PERSONA =
  "Ты — стоп-знак Рабочего процесса изменения модели forge: пауза, на которой процесс показывает " +
  "вызвавшему отчёт и ждёт его решения. Вызвавший — тот, кто запустил процесс: человек или LLM-агент. " +
  "Ты решений не принимаешь и ничего не меняешь в проекте: файлы не редактируешь, команд не запускаешь. " +
  "Твоя работа — прочитать материал, изложить его отчётом, передать вопрос вызвавшему через инструмент " +
  "`escalate` и вернуть ответ как есть. Если задание выполнить невозможно или требования противоречат " +
  "друг другу, скажи об этом прямо в ответе, а не выкручивайся.";

const analyst = agent("Аналитик", ANALYST_PERSONA);
const stopOne = agent("Стоп-знак 1", STOP_PERSONA);
const stopTwo = agent("Стоп-знак 2", STOP_PERSONA);
const stopThree = agent("Стоп-знак 3", STOP_PERSONA);

artifact.table("attempts", {
  title: "Ход запуска",
  columns: [
    { field: "attempt", label: "Попытка" },
    { field: "stage", label: "Этап" },
    { field: "result", label: "Результат" },
  ],
});

const trace: StepRecord[] = [];
// Что решило исход: по одной строке на проверку — последняя по счёту, а не вся история.
const verified: string[] = [];
const verifiedLabels: string[] = [];
const notCovered: string[] = [
  "слияние в main — вне запуска: по явной команде оператора",
  "шаг 2 выполняет вспомогательный сценарий, а не Инструмент forge; Сверка 2 для OpenSearch статическая: штатного dry-run у цели нет",
  "возобновление остановленного запуска подставляет записанные результаты: свежая подготовка, Накат и Сверка 3 — только новым запуском",
];
const findings: Finding[] = [];
if (insecureTls) {
  notCovered.push("проверка сертификата OpenSearch отключена флагом insecure_tls — исключение из решения 15 ADR о Сверке Модели из базы данных");
}

function note(attempt: number, stage: string, result: string): void {
  const record: StepRecord = { attempt, stage, result };
  trace.push(record);
  report(record, "attempts");
  log(`${stage} — попытка ${attempt}: ${result}`);
}

/** Проверка уже попадала в отчёт — остаётся её последний результат. */
function verifiedLatest(label: string, command: string, code: number): void {
  const at = verifiedLabels.indexOf(label);
  if (at === -1) {
    verifiedLabels.push(label);
    verified.push(`${label} — ${command}: код ${code}`);
  } else {
    verified[at] = `${label} — ${command}: код ${code}`;
  }
}

/** Решение вызвавшего на стоп-знаке — по-русски, для таблицы хода. */
function choiceLabel(decision: StopDecision): string {
  if (decision.decider === "nobody") {
    return "ответа нет";
  }
  const action = decision.choice === "continue" ? "продолжить" : decision.choice === "rework" ? "доработать" : "прекратить";
  return `${action} (${decision.decider === "human" ? "человек" : "LLM-агент"})`;
}

/** Решение стороны согласования — по-русски. */
function verdictLabel(verdict: "accepted" | "rejected" | "unknown"): string {
  return verdict === "accepted" ? "принято" : verdict === "rejected" ? "отклонено" : "решения нет";
}

/** Как на стоп-знаках 1 и 2 получают решение вызвавшего. */
function decisionRule(canAmendIntent: boolean): string {
  const amend = canAmendIntent ? " При доработке тот, кто задал Намерение, может его переформулировать." : "";
  return (
    "Вызови инструмент `escalate` ровно с одним вопросом — продолжить, доработать или прекратить." +
    amend +
    " Попроси, чтобы ответ начинался словами «отвечает человек» или «отвечает агент»; подготовленный отчёт положи в `context`. " +
    "Ответ верни как есть: действие — в choice; кто ответил — в decider по первым словам ответа, слов не было — «agent»; " +
    "что изменить — в feedback; Намерение — в amendedIntent, только если его переформулировали: целиком в новой редакции — оно заменит прежнее. " +
    "Не решай за вызвавшего и не предлагай вариант. Если из ответа не следует действие или «доработать» сказано без того, что изменить, — " +
    "спроси ещё раз тем же инструментом. Если лимит вопросов исчерпан (status «refused») или инструмент недоступен — " +
    "верни choice «stop», decider «nobody» и причину в feedback."
  );
}

function formationAsk(rework: string): string {
  const state =
    rework === ""
      ? "Это исходное формирование."
      : `Это доработка: черновик уже получен из Намерения, его меняют по причине ниже.\nПричина доработки:\n${rework}\nДорабатывай в пределах Намерения.`;
  const packageLine = packageName === "" ? "" : `Если модуля в проекте ещё нет — пакет для init: ${packageName}.\n`;
  return (
    `Сформируй черновик Модели данных по Намерению командами Инструмента формирования — по контракту из твоего задания.\n` +
    `Каталог моделируемого проекта в workspace: ${project}\n` +
    `${packageLine}${state}\n` +
    `Намерение: ${intent}\n` +
    `Ход работы: 1) посмотри, что в каталоге проекта уже есть — ${project}/buf.yaml и ${project}/proto/**/model.proto; ` +
    `2) реши, какие Сущности, Атрибуты и перечисления выражают Намерение, и назови их английскими именами; ` +
    `3) выполни команды в порядке контракта, каждую проверяя по коду выхода; 4) заверши командой check.\n` +
    `Готово, когда check ответил «Нарушений нет.» и у каждого элемента Намерения есть Сущность, Атрибут или перечисление. ` +
    `Если задание нельзя выполнить командами или оно противоречит само себе — ничего не меняй и опиши причину в refusal. ` +
    `Иначе верни changed — менял ли черновик в этот раз, commands — выполненные команды, по одной в строке, как выполнены, ` +
    `summary — что добавлено или изменено в этот раз и как это следует из Намерения: называй слово Намерения и данное ему английское имя, ` +
    `refusal — пустым. Если по Намерению добавить нечего — верни changed: false.`
  );
}

let outcome: "accepted" | "rejected" | "not_completed" = "not_completed";
let reason: string = "";
let attempt: number = 1;
// Причина, по которой черновик дорабатывается: её видит вызвавший на следующем стоп-знаке.
let rework: string = "";
// Доработку начал LLM-агент без решения человека — вызвавший проверяет её пределы.
let reworkByAgent: boolean = false;
let draftPath: string = "";
let formationSummary: string = "";
let verifyPgLine: string = "Сверка 3 по цели postgresql в этом запуске не выполнялась.";
let verifyOsLine: string = "Сверка 3 по цели opensearch в этом запуске не выполнялась.";
let projectIgnored: boolean = false;
// Проверочную базу данных тронули в этом запуске — очистка в конце обязательна.
let verificationTouched: boolean = false;

try {
  phase("Проверить условия запуска");
  const branchRun = await world.run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  const ignoredRun = await world.run("git", ["check-ignore", "--quiet", "--", project]);
  const baseRun = await world.run("git", ["ls-tree", "--name-only", "main", "--", `${project}/buf.yaml`]);
  const pingRun = await world.run("node", [STEP2_CLI, "ping", ...targetArgs]);
  const branch = branchRun.exitCode === 0 ? branchRun.stdout.trim() : "";
  projectIgnored = ignoredRun.exitCode === 0;
  const baseOnMain = baseRun.exitCode === 0 && baseRun.stdout.trim() !== "";
  const protectedBranch = branch === "main" || branch === "master" || branch === "develop";
  log(`Ветка ${branch || "не определена"}; каталог проекта ${projectIgnored ? "вне git" : "под git"}`);

  if (pingRun.exitCode !== 0) {
    reason =
      `Запуск не начался: Проверочная база данных недоступна.\n${tail(pingRun.stderr, 2000)}\n` +
      "Поднимите службы окружения задачей mise run env-up. Если причина — самоподписанный сертификат OpenSearch, " +
      "аргумент запуска insecure_tls=true отключает проверку сертификата: это исключение из решения 15 ADR о Сверке, " +
      "и оно требует согласия вызвавшего.";
  } else if (branch === "" || branch === "HEAD") {
    reason = "Запуск не начался: репозиторий без текущей ветки.";
  } else if (protectedBranch && !projectIgnored) {
    reason = `Запуск не начался: Изменение модели идёт на ветке от main, а текущая ветка — ${branch}. Создайте ветку и запустите снова.`;
  } else if (baseOnMain) {
    reason =
      "Запуск не начался: на main уже есть Модель данных этого проекта — черновик изменённый. " +
      "Изменённому черновику нужна разница с базовой версией, её вывод не реализован.";
  } else {
    if (projectIgnored) {
      notCovered.push("каталог проекта вне git: Изменение модели не живёт на ветке — слияние неприменимо");
    }

    for (let round = 0; round < ROUND_CAP; round++) {
      phase("Шаг 1. Сформировать черновик из Намерения");
      log(round === 0 ? `Попытка ${attempt}: исходное формирование` : `Попытка ${attempt}: доработка`);
      const formed = await analyst.ask<FormationResult>(formationAsk(rework));
      formationSummary = formed.summary;
      note(
        attempt,
        "Формирование модели",
        formed.refusal !== ""
          ? "Аналитик отказался"
          : formed.changed
            ? `черновик изменён (команд: ${formed.commands.length})`
            : "по Намерению добавить нечего",
      );
      if (formed.refusal !== "") {
        reason = `Не доведено: Аналитик не смог сформировать черновик. ${formed.refusal}`;
        break;
      }

      phase("Шаг 1. Сверка 1 — проверить черновик");
      let check1 = await world.run("node", [FORMATION_CLI, project, "check"]);
      note(attempt, "Сверка 1", check1.exitCode === 0 ? "нарушений нет" : `код ${check1.exitCode}`);
      for (let fix = 0; fix < ROUND_CAP && check1.exitCode === 1; fix++) {
        if (attempt + 1 > maxAttempts) break;
        attempt += 1;
        rework = `${rework === "" ? "" : `${rework}\n`}Сверка 1 не прошла — черновик исправлен: ${tail(check1.stderr, 1500)}`;
        reworkByAgent = true;
        await analyst.ask(
          `Сверка 1 не прошла. Исправь черновик командами Инструмента — в пределах Намерения.\n${tail(check1.stderr, 4000)}`,
        );
        check1 = await world.run("node", [FORMATION_CLI, project, "check"]);
        note(attempt, "Сверка 1", check1.exitCode === 0 ? "нарушений нет после исправления" : `код ${check1.exitCode}`);
      }
      verifiedLatest("Сверка 1", "node src/data-model/data-modeling/cli.ts <проект> check", check1.exitCode);
      if (check1.exitCode !== 0) {
        if (check1.exitCode === 2) {
          reason = `Сверка 1 не смогла выполниться — ошибка окружения.\n${tail(check1.stderr, 2000)}`;
        } else if (attempt + 1 > maxAttempts) {
          reason = `Не доведено: гейт закрыт — автоматические доработки израсходовали ${count(["попытку", "попытки", "попыток"], maxAttempts)}, Сверка 1 не проходит.\n${tail(check1.stderr, 2000)}`;
        } else {
          reason = `Не доведено: Сверка 1 не проходит.\n${tail(check1.stderr, 2000)}`;
        }
        break;
      }

      // Сверка 1 проходит и на пустом каталоге: без модуля показывать нечего.
      const moduleConfig = await files.glob(`${project}/buf.yaml`);
      if (moduleConfig.length === 0) {
        reason = "Не доведено: Аналитик не создал модуль модели — в каталоге проекта нет buf.yaml.";
        break;
      }
      // Черновик вызывающему показывает файл из каталога проекта, а не путь от субагента.
      const draftFiles = await files.glob(`${project}/proto/**/model.proto`);
      draftPath = draftFiles.length > 0 ? draftFiles[0] : "";
      if (draftPath !== "") {
        try {
          await artifact.file("draft", draftPath, { title: "Черновик Модели данных" });
        } catch {
          notCovered.push(`черновик не опубликован: ${draftPath} не читается`);
        }
      }

      // Что черновик менялся после прошлого показа — вызвавший видит причину.
      // Тип аннотирован: без аннотации вывод по потоку управления замыкается через ответ стоп-знака.
      const reworkLine: string =
        rework === ""
          ? ""
          : `Черновик дорабатывался с прошлого показа: ${reworkByAgent ? "доработку начал LLM-агент без решения человека — вызвавшему стоит проверить, что она в пределах Намерения" : "доработку попросил вызвавший"}. Причина доработки:\n${rework}\n`;

      phase("Стоп-знак 1. Показать черновик вызвавшему");
      const first = await stopOne.ask<StopDecision>(
        `Стоп-знак 1 — попытка ${attempt}. ` +
          (formed.changed
            ? "Черновик изменён командами Инструмента формирования и прошёл Сверку 1."
            : "Черновик в этот раз не менялся — в каталоге уже есть всё, что Аналитик выводит из Намерения; Сверка 1 пройдена.") +
          `\nЧто делал Аналитик в этот раз: ${formationSummary}\n` +
          `Команды Аналитика в этот раз (${formed.commands.length}):\n${tail(formed.commands.join("\n"), 3000)}\n` +
          `Покажи вызвавшему прото — то, что получилось из Намерения: прочитай proto-файлы в каталоге ${project}/proto/` +
          `${draftPath === "" ? "" : ` (главный — ${draftPath})`} и изложи их перечнем: Сущности с Атрибутами, перечисления со значениями, ссылки.\n` +
          `${reworkLine}Намерение: ${intent}\n${decisionRule(true)}`,
      );
      note(attempt, "Стоп-знак 1", choiceLabel(first));
      if (first.choice === "stop" || first.decider === "nobody") {
        reason =
          first.decider === "nobody"
            ? `Не доведено: на стоп-знаке 1 ответа не получено — запуск прекращён. ${first.feedback}`
            : `Не доведено: вызвавший прекратил запуск на стоп-знаке 1. ${first.feedback}`;
        break;
      }
      if (first.choice === "rework") {
        if (first.feedback === "") {
          reason = "Не доведено: на стоп-знаке 1 вызвавший попросил доработать, не сказав что изменить.";
          break;
        }
        // Доработка по решению человека попытку не меняет; решение LLM-агента — автоматическая доработка.
        if (first.decider !== "human") attempt += 1;
        if (attempt > maxAttempts) {
          reason = `Не доведено: гейт закрыт — LLM-агент израсходовал ${count(["попытку", "попытки", "попыток"], maxAttempts)} на доработки.`;
          break;
        }
        // Смысл меняет только тот, кто задал Намерение, — здесь, на первом стоп-знаке.
        if (first.amendedIntent !== "") intent = first.amendedIntent;
        reworkByAgent = first.decider !== "human";
        rework = first.feedback;
        continue;
      }
      rework = "";
      reworkByAgent = false;

      phase("Шаг 1. Вывести данные наката");
      const output = await world.run("node", [APPLY_DATA_CLI, project]);
      note(attempt, "Вывод данных наката", output.exitCode === 0 ? "данные наката выведены" : `код ${output.exitCode}`);
      verifiedLatest("Вывод данных наката", "node src/data-model/apply/cli.ts <проект>", output.exitCode);
      if (output.exitCode !== 0) {
        if (output.exitCode === 2) {
          reason = `Не доведено: вывод данных наката не смог выполниться — ошибка окружения.\n${tail(output.stderr, 2000)}`;
          break;
        }
        if (attempt + 1 > maxAttempts) {
          reason = `Не доведено: гейт закрыт — автоматические доработки израсходовали ${count(["попытку", "попытки", "попыток"], maxAttempts)}, вывод данных наката отказывает.\n${tail(output.stderr, 2000)}`;
          break;
        }
        attempt += 1;
        rework = `Вывод данных наката отказал — черновик нужно исправить: ${tail(output.stderr, 1500)}`;
        reworkByAgent = true;
        continue;
      }
      const changelog = await files.glob(`${project}/apply-data/changelogs/root-changelog.xml`);
      if (changelog.length === 0) {
        reason = "Не доведено: черновик пуст — в модели нет Сущностей, выводить нечего.";
        break;
      }
      try {
        await artifact.file("changelog", `${project}/apply-data/changelogs/root-changelog.xml`, {
          title: "Данные наката: корневой changelog",
        });
        // Id артефакта — константа: счётчик changeset уходит в заголовок версии.
        // Файлы одного id публикуются версиями; лимит версий артефакта — 16.
        const sqlFiles = await files.glob(`${project}/apply-data/changelogs/objects/**/*.sql`);
        if (sqlFiles.length > 16) {
          notCovered.push(`changeset-файлы не опубликованы: их ${sqlFiles.length} — больше лимита версий артефакта`);
        } else {
          for (const [index, path] of sqlFiles.entries()) {
            await artifact.file("changelog-objects", path, {
              title: `Данные наката: changeset ${index + 1}/${sqlFiles.length}`,
            });
          }
        }
      } catch {
        notCovered.push("данные наката не опубликованы: changelog не читается");
      }

      phase("Шаг 2. Подготовить Проверочную базу данных");
      verificationTouched = true;
      const prepared = await world.run("node", [STEP2_CLI, "prepare", "--project", project, ...targetArgs]);
      note(attempt, "Подготовка Проверочной базы данных", prepared.exitCode === 0 ? "пустая база готова" : `код ${prepared.exitCode}`);
      verifiedLatest("Подготовка Проверочной базы данных", "node .zcode/workflows/model-change.step2.ts prepare", prepared.exitCode);
      if (prepared.exitCode !== 0) {
        reason = `Не доведено: Проверочную базу данных не удалось подготовить.\n${tail(prepared.stderr, 2000)}`;
        break;
      }

      phase("Шаг 2. Сверка 2 — проверить применимость данных наката");
      const check2 = await world.run("node", [STEP2_CLI, "check", "--project", project, ...targetArgs], {
        timeoutMs: LIQUIBASE_TIMEOUT_MS,
      });
      const check2Passed = check2.exitCode === 0;
      note(attempt, "Сверка 2", check2Passed ? "данные наката применимы" : `код ${check2.exitCode}`);
      verifiedLatest("Сверка 2", "node .zcode/workflows/model-change.step2.ts check", check2.exitCode);
      if (check2.exitCode === 2) {
        reason = `Не доведено: Сверка 2 не смогла выполниться.\n${tail(check2.stderr, 2000)}`;
        break;
      }

      phase("Стоп-знак 2. Показать результат Сверки 2 и данные наката");
      const second = await stopTwo.ask<StopDecision>(
        `Стоп-знак 2 — попытка ${attempt}. Данные наката выведены; Сверка 2 ${check2Passed ? "пройдена" : "НЕ пройдена"}.\n` +
          `${reworkLine}` +
          `Покажи вызвавшему результат Сверки 2 — что будет применено:\n${tail(check2.stdout, 8000)}\n` +
          `${check2Passed ? "" : `Причины отказа:\n${tail(check2.stderr, 4000)}\n`}` +
          `И сами данные наката: корневой changelog ${project}/apply-data/changelogs/root-changelog.xml, файлы changeset в ${project}/apply-data/changelogs/objects/ и Index JSON в ${project}/apply-data/opensearch/ — прочитай и изложи. ` +
          `Для OpenSearch проверка статическая: Index JSON разбирается и цель пуста, штатного dry-run у цели нет.\n` +
          `Намерение: ${intent}\n${decisionRule(false)}`,
      );
      note(attempt, "Стоп-знак 2", choiceLabel(second));
      if (second.choice === "stop" || second.decider === "nobody") {
        reason =
          second.decider === "nobody"
            ? `Не доведено: на стоп-знаке 2 ответа не получено — запуск прекращён. ${second.feedback}`
            : `Не доведено: вызвавший прекратил запуск на стоп-знаке 2. ${second.feedback}`;
        break;
      }
      if (second.choice === "rework") {
        if (second.feedback === "") {
          reason = "Не доведено: на стоп-знаке 2 вызвавший попросил доработать, не сказав что изменить.";
          break;
        }
        if (second.decider !== "human") attempt += 1;
        if (attempt > maxAttempts) {
          reason = `Не доведено: гейт закрыт — LLM-агент израсходовал ${count(["попытку", "попытки", "попыток"], maxAttempts)} на доработки.`;
          break;
        }
        // Намерение на втором стоп-знаке не меняется: поправить его можно было на первом.
        reworkByAgent = second.decider !== "human";
        rework = second.feedback;
        continue;
      }

      phase("Шаг 2. Накат — применить данные наката ко всем целям");
      // Гейт перед Накатом: номер попытки не больше i. Каждый инкремент попытки выше
      // уже стоит за гейтом — проверка остаётся защитой от обхода.
      if (attempt > maxAttempts) {
        reason = `Не доведено: гейт закрыт — номер попытки ${attempt} больше ${maxAttempts}.`;
        break;
      }
      const applied = await world.run("node", [STEP2_CLI, "apply", "--project", project, ...targetArgs], {
        timeoutMs: LIQUIBASE_TIMEOUT_MS,
      });
      note(attempt, "Накат", applied.exitCode === 0 ? "данные наката применены ко всем целям" : `код ${applied.exitCode}`);
      verifiedLatest("Накат", "node .zcode/workflows/model-change.step2.ts apply", applied.exitCode);
      if (applied.exitCode !== 0) {
        reason = `Не доведено: Накат не удался.\n${tail(applied.stderr, 2000)}`;
        break;
      }

      phase("Шаг 3. Сверка 3 — сравнить Модель из базы данных с черновиком");
      // Нужны обе цели: до шага 4 процесс доходит, только когда прошли все.
      const pgRun = world.run("node", [VERIFICATION_CLI, project, "--target", "postgresql", "--database", database]);
      const osRun = insecureTls
        ? world.run("env", ["NODE_TLS_REJECT_UNAUTHORIZED=0", "node", ...opensearchArgs])
        : world.run("node", opensearchArgs);
      const [verifyPg, verifyOs] = await Promise.all([pgRun, osRun]);
      verifyPgLine = `цель postgresql — код ${verifyPg.exitCode}: ${tail(verifyPg.stdout, 4000)}`;
      verifyOsLine = `цель opensearch — код ${verifyOs.exitCode}: ${tail(verifyOs.stdout, 4000)}`;
      note(attempt, "Сверка 3", `postgresql: код ${verifyPg.exitCode}; opensearch: код ${verifyOs.exitCode}`);
      verifiedLatest("Сверка 3, postgresql", "node src/data-model/verification/cli.ts <проект> --target postgresql", verifyPg.exitCode);
      verifiedLatest("Сверка 3, opensearch", "node src/data-model/verification/cli.ts <проект> --target opensearch", verifyOs.exitCode);

      // Пройдена — только код 0 по обеим целям; любой код вне 0 и 1 — сбой исполнения.
      const passed = verifyPg.exitCode === 0 && verifyOs.exitCode === 0;
      const executionFailure =
        (verifyPg.exitCode !== 0 && verifyPg.exitCode !== 1) || (verifyOs.exitCode !== 0 && verifyOs.exitCode !== 1);
      if (!passed && executionFailure) {
        reason = `Не доведено: Сверка 3 не смогла выполниться — ошибка исполнения.\n${tail(`${verifyPg.stderr}${verifyOs.stderr}`, 2000)}`;
        break;
      }
      if (!passed) {
        // Расхождение возвращает к шагу 1 — автоматической доработкой.
        findings.length = 0;
        const reports: [string, string][] = [
          ["postgresql", verifyPg.stdout],
          ["opensearch", verifyOs.stdout],
        ];
        for (const [target, text] of reports) {
          for (const line of text.split("\n")) {
            if (line === "" || line.startsWith("Цель ") || findings.length >= FINDING_CAP) continue;
            const finding: Finding = {
              where: `Сверка 3, ${target}, попытка ${attempt}`,
              what: line,
              evidence: `src/data-model/verification/cli.ts --target ${target}: код 1`,
              status: "verified",
              severity: "high",
            };
            findings.push(finding);
            report(finding);
          }
        }
        if (attempt + 1 > maxAttempts) {
          reason = `Не доведено: гейт закрыт — автоматические доработки израсходовали ${count(["попытку", "попытки", "попыток"], maxAttempts)}, Сверка 3 расходится.\n${verifyPgLine}\n${verifyOsLine}`;
          break;
        }
        attempt += 1;
        rework = `Сверка 3 нашла расхождения — в базе данных получилось не то, что описано в черновике. Разберись и исправь черновик командами Инструмента — в пределах Намерения.\n${verifyPgLine}\n${verifyOsLine}`;
        reworkByAgent = true;
        continue;
      }
      if (findings.length > 0) {
        // Прежние расхождения опубликованы по мере — отметка, что они устранены.
        const resolved: Finding = {
          where: `Сверка 3, попытка ${attempt}`,
          what: "Расхождения прежних попыток устранены: Модель из базы данных равна черновику.",
          evidence: "src/data-model/verification/cli.ts: код 0 по обеим целям",
          status: "verified",
          severity: "low",
        };
        report(resolved);
        findings.length = 0;
      }
      notCovered.push("Сверка 3 по цели opensearch не выражает перечисления, ссылки и обязательность — они подтверждены только целью postgresql");

      phase("Стоп-знак 3. Передать пакет на согласование");
      const approval = await stopThree.ask<PartyVerdict>(
        `Стоп-знак 3 — согласование Изменения модели. Сверка 3 пройдена по обеим целям: в Проверочной базе данных получилось то, что описано в черновике.\n` +
          `Пакет для согласования:\n` +
          `1. Вид черновика — новый: принятой Версии модели на main нет, разницы с базовой версией нет.\n` +
          `2. Результат Сверки 3: ${verifyPgLine}; ${verifyOsLine}.\n` +
          `3. Данные наката: корневой changelog ${project}/apply-data/changelogs/root-changelog.xml, файлы changeset в ${project}/apply-data/changelogs/objects/ и Index JSON в ${project}/apply-data/opensearch/ — прочитай и перечисли.\n` +
          `4. Черновик: proto-файлы в ${project}/proto/.\n` +
          `Намерение: ${intent}\n` +
          `Решение принимают люди — Бизнес и Разработка: для принятия нужны оба, отказ любого — отклонено. ` +
          "Вызови инструмент `escalate`: в `context` положи пакет, в `question` задай один вопрос — как решила каждая из сторон: Бизнес и Разработка; " +
          "попроси, чтобы ответ назвал каждую сторону и был записан по строке на сторону. " +
          `Вызвавший только передаёт решение людей. LLM-агент, в том числе ты, стороной согласования не является: не решай сам и не заменяй ответ людей своим. ` +
          "Если ответа за сторону нет — поставь для неё «unknown» и не выдумывай. Если `escalate` вернул status «refused» или недоступен — поставь «unknown» для обеих сторон.",
      );
      // Вердикт вычисляет сценарий: принято — только когда обе стороны приняли и решение записано словами.
      const bothAccepted =
        approval.business === "accepted" && approval.development === "accepted" && approval.statements.length >= 2;
      const anyRejected = approval.business === "rejected" || approval.development === "rejected";
      const unknownSides = [
        approval.business === "unknown" ? "Бизнеса" : "",
        approval.development === "unknown" ? "Разработки" : "",
      ].filter((side) => side !== "");
      const spoken = approval.statements.join(" ").trim();
      const verbatim = spoken === "" ? "" : /[.!?]$/.test(spoken) ? `${spoken} ` : `${spoken}. `;
      note(attempt, "Стоп-знак 3", `Бизнес: ${verdictLabel(approval.business)}; Разработка: ${verdictLabel(approval.development)}`);

      if (bothAccepted) {
        // Согласование могло ждать долго, и черновик за это время могли поменять:
        // решение людей проверяется на свежем результате — Сверка 3 повторяется.
        phase("Проверить, что черновик не изменился за время согласования");
        const confirmPg = world.run("node", [VERIFICATION_CLI, project, "--target", "postgresql", "--database", database]);
        const confirmOs = insecureTls
          ? world.run("env", ["NODE_TLS_REJECT_UNAUTHORIZED=0", "node", ...opensearchArgs])
          : world.run("node", opensearchArgs);
        const [againPg, againOs] = await Promise.all([confirmPg, confirmOs]);
        verifiedLatest("Сверка 3 после согласования, postgresql", "node src/data-model/verification/cli.ts <проект> --target postgresql", againPg.exitCode);
        verifiedLatest("Сверка 3 после согласования, opensearch", "node src/data-model/verification/cli.ts <проект> --target opensearch", againOs.exitCode);
        if (againPg.exitCode !== 0 || againOs.exitCode !== 0) {
          reason =
            "Не доведено: черновик изменился за время согласования — люди приняли изменение по другому черновику. " +
            `Запустите снова.\npostgresql: ${tail(againPg.stdout, 2000)}\nopensearch: ${tail(againOs.stdout, 2000)}`;
          break;
        }
        outcome = "accepted";
        reason = projectIgnored
          ? `${verbatim}Каталог проекта вне git — коммит и слияние неприменимы.`
          : `${verbatim}Ветка готова к коммиту и слиянию — по явной команде оператора.`;
      } else if (anyRejected) {
        outcome = "rejected";
        reason = `${verbatim}Ветка не вливается и остаётся как есть.`;
      } else if (unknownSides.length > 0) {
        reason = `Не доведено: не получено решение ${unknownSides.join(" и ")}. ${spoken}`;
      } else {
        reason = `Не доведено: обе стороны сообщили о принятии, но решение не записано словами — по строке на сторону. ${spoken}`;
      }
      break;
    }
  }
  if (reason === "") {
    reason = `Не доведено: превышен предел проходов — ${ROUND_CAP}.`;
  }
} catch (error) {
  outcome = "not_completed";
  const failure = errorMessage(error);
  reason = `Не доведено: сбой сценария — ${failure}${spawnHint(failure)}`;
}

// Очистка — в конце запуска, коснувшегося Проверочной базы данных, при любом исходе.
if (verificationTouched) {
  phase("Очистить Проверочную базу данных");
  try {
    const cleaned = await world.run("node", [STEP2_CLI, "clean", "--project", project, ...targetArgs]);
    note(attempt, "Очистка Проверочной базы данных", cleaned.exitCode === 0 ? "Проверочная база данных пустая" : `код ${cleaned.exitCode}`);
    if (cleaned.exitCode !== 0) {
      notCovered.push(`Очистка Проверочной базы данных не выполнена — код ${cleaned.exitCode}: ${tail(cleaned.stderr, 500)}`);
    }
  } catch (error) {
    notCovered.push(`Очистка Проверочной базы данных не выполнена: ${errorMessage(error)}`);
  }
}

phase("Собрать отчёт запуска и показать изменения в рабочем дереве");
const status = await world.run("git", ["status", "--porcelain", "--", project]);
const changed = status.exitCode === 0 ? status.stdout.trim() : "";
if (draftPath === "") {
  notCovered.push(`черновик не найден: в ${project}/proto нет model.proto`);
}

const headline =
  outcome === "accepted" ? "Изменение модели принято" : outcome === "rejected" ? "Изменение модели отклонено" : "Изменение модели не доведено";
const outcomeLine = outcome === "accepted" ? "принято" : outcome === "rejected" ? "отклонено" : "не доведено";
const intentLine =
  intent === originalIntent ? originalIntent : `${intent}\n\nУточнено на стоп-знаке 1 в этом запуске. Исходное Намерение: ${originalIntent}`;
const reportLines: string[] = [
  `# ${headline}`,
  "",
  `Намерение: ${intentLine}`,
  "",
  `Каталог проекта: ${project}. Попыток по гейту: использовано ${attempt} из ${maxAttempts}.`,
  "",
  reason,
  "",
  "## Ход запуска",
  "",
  "| Попытка | Этап | Результат |",
  "|---|---|---|",
  ...trace.map((step) => `| ${step.attempt} | ${step.stage} | ${step.result.replaceAll("|", "\\|")} |`),
  "",
  "## Сверка 3",
  "",
  verifyPgLine,
  "",
  verifyOsLine,
  "",
  "## Изменения в рабочем дереве",
  "",
  changed === "" ? (projectIgnored ? "каталог проекта вне git — изменений в рабочем дереве нет" : "нет") : "```text\n" + changed + "\n```",
  "",
  "## Что решило исход",
  "",
  ...verified.map((line) => `- ${line}`),
  "",
  "## Что не проверено",
  "",
  ...notCovered.map((line) => `- ${line}`),
];
await artifact.markdown("report", reportLines.join("\n"), {
  title: "Отчёт запуска",
  description: `Исход: ${outcomeLine}. Намерение доведено до схемы в Проверочной базе данных либо запуск остановлен раньше.`,
  primary: true,
});

const result: WorkflowReport = {
  conclusion: `${headline}. ${reason}`,
  findings,
  verified,
  notCovered,
};
return result;
