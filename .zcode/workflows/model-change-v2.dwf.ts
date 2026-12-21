/* zcode-workflow
description: "Рабочий процесс изменения модели forge model-change-v2: от Намерения
  до Версии модели в S3 и комплекта в проекте — открытие Изменения модели,
  формирование черновика в рабочем каталоге запуска, три Сверки, Накат,
  стоп-знаки, согласование; принятое изменение публикуется в S3 и последним
  шагом доставляется в каталог назначения — model/ и kit/ остаются у
  потребителя; к forge процесс обращается только инструментами MCP —
  мостом-файлом .zcode/workflows/forge-bridge.mjs рядом со сценарием."
whenToUse: "Когда нужно провести Изменение модели данных от Намерения до принятой
  Версии модели в S3 и комплекта в проекте по шагам ADR
  docs/adr/model-change-workflow.md, не привязываясь к машине forge: процесс зовёт
  только инструменты MCP сервера Инструментов forge и переносится копией двух
  файлов — сценария и моста; черновик живёт в рабочем каталоге запуска и
  зеркалится в S3, принятый запуск публикует Версию модели и оставляет в
  каталоге назначения model/ и kit/."
args:
  intent:
    type: string
    description: Намерение — что нужно получить от Модели данных, свободным текстом.
    required: true
  model:
    type: string
    description: "Имя модели записи — строчные латинские буквы, цифры и дефисы:
      пакет, с которого начинается Изменение модели; формирование пишет в её
      файл proto/<project>/<model>/v1/<model>.proto."
    required: true
  destination:
    type: string
    description: "Каталог доставки в рабочем каталоге запуска — относительный путь
      без «..», не корень модуля buf и не рабочий каталог запуска: после принятия
      в нём появляются model/ (Модель данных) и kit/ (комплект Данных наката);
      по умолчанию models/<project>."
  project:
    type: string
    description: "Имя проекта-потребителя в S3 — строчные латинские буквы, цифры
      и дефисы: адрес проекта models/<project>/, одна Версия модели и один
      комплект на проект; пространство имён модуля выводится из него
      автоматически."
    required: true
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

// Рабочий процесс изменения модели (model-change-v2) — от Намерения до Версии
// модели в S3 и комплекта в проекте, по шагам решения docs/adr/model-change-workflow.md.
// К forge обращается только инструментами MCP сервера Инструментов — мостом, файлом
// .zcode/workflows/forge-bridge.mjs рядом со сценарием: идёт к работающему серверу
// по HTTP, токен — переменная окружения FORGE_MCP_HTTP_TOKEN. Процесс переносится
// в другой проект ZCode копией двух файлов — сценария и моста.
//
// Что чем выполняется:
// - открытие Изменения модели — инструмент model_versioning_open: рабочий каталог
//   запуска в forge, вид — новое или изменённое — и базовая Версия модели; путь
//   рабочего каталога процесс передаёт всем Инструментам запуска как project;
// - формирование черновика — субагент «Аналитик» инструментами формирования по MCP
//   — по контракту инструментов из своего задания;
// - Сверка 1, вывод данных наката, Сверка 3, шаг 2 (подготовка Проверочной базы
//   данных, Сверка 2, Накат, очистка) — Инструменты forge по MCP, детерминированные
//   гейты; материал запуска (черновик и Данные наката) — инструментами чтения;
// - черновик зеркалится в S3 инструментом model_versioning_save дважды — после
//   Сверки 1 и после вывода Данных наката: люди на стоп-знаках видят материал,
//   равный записанному;
// - стоп-знаки — субагенты-посредники: решение процесс получает от вызвавшего
//   через эскалацию (инструмент субагента `escalate`), на третьем — от людей;
// - публикация принятого — инструмент model_versioning_publish: ссылка из
//   ответа — проект, модель, версия прото и сумма манифеста — идёт мосту и
//   в отчёт; Версия модели отождествляется суммой манифеста, номеров нет;
// - доставка принятого — мост командой deliver, последний шаг запуска: читает
//   Модель данных и комплект Данных наката из S3 по манифесту модели в корне
//   адреса, сверяет суммы записанного с манифестом и оставляет их в каталоге
//   назначения — model/ и kit/ — у потребителя; процесс сверх того сверяет
//   суммы с материалом стоп-знаков.
//
// Ограничения:
// - веток Изменения модели нет: Модель данных и Данные наката живут в S3; коммит
// и слияние у проекта-потребителя — его дело, процесс их не выполняет;
// - один запуск на сервер Инструментов одновременно: база и префикс Проверочной
// базы данных общие;
// - инструмент вызывается мостом — файлом .zcode/workflows/forge-bridge.mjs
// рядом со сценарием, относительным путём от рабочего каталога запуска:
// процесс не зависит от машины forge; при подключённом к сеансу сервере
// заменяется нативным инструментом MCP харнеса;
// - рабочий каталог запуска убирается в конце запуска при любом исходе, если
// Изменение модели открыто; доставка читает только S3 и не зависит от машины
// forge — она не ждёт, что в forge что-то осталось;
// - каталог назначения процесс трогает только после принятия, и только внутри
// model/ и kit/: посторонние файлы там — отказ моста, исход «не доведено»;
// - пауза пережила сеанс — запускайте заново, а не возобновляйте старый запуск:
// возобновление подставляет записанные результаты подготовки, Наката и Сверки 3,
// и решение окажется не на свежем результате;
// - остановленный запуск не гарантирует очистки: Проверочную базу данных очистит
// подготовка следующего запуска, рабочий каталог запуска убирается командой
// Версионирования clean по его пути.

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

/** Доставка — главному агенту: куда и что оказалось в проекте. */
interface DeliveryState {
  /** Каталог назначения — относительный путь в рабочем каталоге запуска. */
  destination: string;
  /** True — Модель данных и комплект Данных наката записаны и сверены; false — принятого комплекта в назначении нет. */
  delivered: boolean;
  /** Число файлов Модели данных в model/ каталога назначения. */
  model: number;
  /** Число файлов комплекта Данных наката в kit/ каталога назначения. */
  kit: number;
  /** Почему принятого комплекта в назначении нет; пусто, если он доставлен или до доставки запуск не дошёл. */
  reason: string;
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
  delivery: DeliveryState;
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

/** Подсказка к сбоям запуска команды: у процесса ZCode другой PATH, чем у оболочки с профилем. */
function spawnHint(message: string): string {
  const commandMissing = message.includes("did not run to completion") && message.includes("ENOENT");
  return commandMissing
    ? "\nКоманда не найдена по PATH процесса ZCode — он не читает профиль оболочки. Рабочему процессу нужен в этом PATH node; инструментам, кроме того, — переменная окружения FORGE_MCP_HTTP_TOKEN и работающий сервер Инструментов (в forge: mise daemons start tools-serve)."
    : "";
}

/** Хвост текста — для передачи вывода команд в задания субагентов. */
function tail(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(trimmed.length - limit)}`;
}

/** Число с существующим словом в родительном падеже: 1 попытка, 2 попытки, 5 попыток. */
function count(forms: [string, string, string], number: number): string {
  const mod10 = number % 10;
  const mod100 = number % 100;
  const form = mod10 === 1 && mod100 !== 11 ? 0 : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 1 : 2;
  return `${number} ${forms[form]}`;
}

const originalIntent = argText("intent", "");
const model = argText("model", "");
const consumerProject = argText("project", "");
const database = argText("database", "forge_verification");
const indexPrefix = argText("index_prefix", "forge_verification_");
const maxAttempts = argCount("max_attempts", 3);
const insecureTls = argFlag("insecure_tls");
// Аргумент назначения — как задан: пустые сегменты и «.» убираются, «..» остаётся
// и ловится проверкой аргументов.
const destinationArg = argText("destination", "");
const destinationSegments = destinationArg.split("/").filter((segment) => segment !== "" && segment !== ".");
const destination =
  destinationSegments.length > 0 ? destinationSegments.join("/") : `models/${consumerProject}`;

const BRIDGE = ".zcode/workflows/forge-bridge.mjs";

/** Результат вызова инструмента по MCP — как у командного гейта: код и вывод. */
interface ToolRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Единственная команда процесса — мост-файл рядом со сценарием: вызов
 *  Инструмента или доставка. Незаданный предел можно только опустить:
 *  сериализация аргументов превращает явный undefined в null, и фасад
 *  отклоняет третий аргумент не того вида. */
async function runBridge(argv: readonly string[], opts?: { timeoutMs?: number }): Promise<ToolRun> {
  return world.run("node", [BRIDGE, ...argv], ...(opts === undefined ? [] : [opts]));
}

/** Вызов Инструмента по MCP мостом — файлом процесса: результат — как у командного
 *  гейта. Код 3 моста — отказ вызова: исключение завершает запуск «не доведено». */
async function call(
  tool: string,
  toolArgs: Record<string, string | boolean | readonly string[]>,
  opts?: { timeoutMs?: number },
): Promise<ToolRun> {
  const run = await runBridge(["call", tool, JSON.stringify(toolArgs)], opts);
  if (run.exitCode === 3) {
    throw new Error(`Инструмент ${tool} не вызван по MCP: ${tail(run.stderr, 2000)}`);
  }
  return run;
}

/** Файл материала запуска из инструмента чтения: путь относительно рабочего
 *  каталога запуска, размер, контрольная сумма и содержимое. */
interface ProjectFile {
  path: string;
  size: number;
  sha256: string;
  content: string;
}

/** Рабочий каталог запуска — путь из ответа открытия; до открытия — пустой. */
let modelProject = "";

/** Материал запуска инструментом чтения: черновик или Данные наката.
 *  Пустой перечень — материала нет: это результат, а не отказ. */
async function readFiles(tool: "read_draft" | "read_apply_data"): Promise<ProjectFile[]> {
  const run = await call(tool, { project: modelProject });
  const payload = JSON.parse(run.stdout) as { files: ProjectFile[] };
  return payload.files;
}

/** Ответ открытия Изменения модели — строка JSON из stdout Инструмента. */
interface OpenedChange {
  /** Путь рабочего каталога запуска относительно корня forge. */
  workDir: string;
  /** Идентификатор Изменения модели. */
  changeId: string;
  /** Вид Изменения модели: новое — принятых Версий модели нет, изменённое — дополняет базовую. */
  kind: "new" | "changed";
  /** Сумма манифеста базовой Версии модели — ею Версия модели отождествляется;
   *  у нового Изменения модели её нет. */
  baseManifestSha256?: string;
  /** Путь комплекта базовой Версии модели в рабочем каталоге — у изменённого
   *  Изменения модели: вывод, подготовка и Сверка 2 получают его аргументом base_kit. */
  baseKitDir?: string;
}

/** Открытие из ответа Инструмента; ответ не той формы — undefined. */
function parseOpened(stdout: string): OpenedChange | undefined {
  try {
    const payload = JSON.parse(stdout) as {
      status?: unknown;
      workDir?: unknown;
      changeId?: unknown;
      kind?: unknown;
      baseManifestSha256?: unknown;
      baseKitDir?: unknown;
    };
    if (
      payload.status !== "opened" ||
      typeof payload.workDir !== "string" ||
      payload.workDir === "" ||
      typeof payload.changeId !== "string" ||
      (payload.kind !== "new" && payload.kind !== "changed")
    ) {
      return undefined;
    }
    return {
      workDir: payload.workDir,
      changeId: payload.changeId,
      kind: payload.kind,
      ...(typeof payload.baseManifestSha256 === "string" ? { baseManifestSha256: payload.baseManifestSha256 } : {}),
      ...(typeof payload.baseKitDir === "string" ? { baseKitDir: payload.baseKitDir } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Ссылка на Версию модели проекта — из ответа публикации: проект, версия
 *  прото строкой и сумма манифеста проекта; её получает мост доставки.
 *  Версия модели одна на проект — модель ссылка не называет. */
interface VersionReference {
  project: string;
  version: string;
  sha256: string;
}

/** Ответ публикации — строка JSON из stdout Инструмента. */
interface PublishedVersion {
  /** Версия прото и индексов — та же, что в ссылке. */
  version: string;
  /** Ссылка на Версию модели проекта — её получает мост доставки и отчёт. */
  reference: VersionReference;
}

/** Публикация из ответа Инструмента; ответ не той формы — undefined. */
function parsePublished(stdout: string): PublishedVersion | undefined {
  try {
    const payload = JSON.parse(stdout) as {
      status?: unknown;
      version?: unknown;
      reference?: { project?: unknown; version?: unknown; sha256?: unknown };
    };
    const reference = payload.reference;
    if (
      reference?.project !== consumerProject ||
      payload.status !== "published" ||
      typeof payload.version !== "string" ||
      payload.version === "" ||
      reference.version !== payload.version ||
      typeof reference.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(reference.sha256)
    ) {
      return undefined;
    }
    return {
      version: payload.version,
      reference: { project: reference.project, version: reference.version, sha256: reference.sha256 },
    };
  } catch {
    return undefined;
  }
}

/** Путь лежит в каталоге или совпадает с ним — по сегментам, без «.» и пустых. */
function isInsideDirectory(path: string, directory: string): boolean {
  const inside = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  const root = directory.split("/").filter((segment) => segment !== "" && segment !== ".");
  return inside.length >= root.length && root.every((segment, at) => inside[at] === segment);
}

/** Файл доставки из перечня моста: путь относительно каталога назначения с префиксом model/ или kit/. */
interface DeliveryFile {
  path: string;
  source: "model" | "kit";
  size: number;
  sha256: string;
}

/** Доставка комплектом — как её завершил мост: доставлено с перечнем файлов или
 *  не доставлено с кодом и причиной. */
type DeliveryOutcome =
  | { delivered: true; files: DeliveryFile[]; removed: string[] }
  | { delivered: false; exitCode: number; reason: string };

/** Доставка Модели данных и комплекта Данных наката мостом — командой deliver
 *  по ссылке из ответа публикации. Код 0 — записано и сверено мостом с
 *  манифестом модели; любой другой код — не доставлено, причина — в выводе моста. */
async function deliver(reference: VersionReference): Promise<DeliveryOutcome> {
  const run = await runBridge(["deliver", JSON.stringify({ reference, destination })]);
  if (run.exitCode !== 0) {
    const cause = tail(`${run.stdout}\n${run.stderr}`, 2000);
    return { delivered: false, exitCode: run.exitCode, reason: cause === "" ? "мост не назвал причину" : cause };
  }
  try {
    const payload = JSON.parse(run.stdout) as { files?: DeliveryFile[]; removed?: string[] };
    if (!Array.isArray(payload.files) || !Array.isArray(payload.removed)) {
      throw new Error("перечень файлов не массив");
    }
    return { delivered: true, files: payload.files, removed: payload.removed };
  } catch (error) {
    return { delivered: false, exitCode: 0, reason: `мост завершился нулём, но не напечатал перечень доставленных файлов: ${errorMessage(error)}` };
  }
}

/** Доставленное равно показанному: каждый файл из ответов read_draft и
 *  read_apply_data на стоп-знаках доставлен с той же суммой — Сверка 3
 *  сравнивает образы, а не байты. Файлы комплекта без показанной суммы —
 *  инструкция, сценарий наката, манифест, драйвер — сверены только мостом.
 *  Возвращаются расхождения строками. */
function deliveryMismatches(
  delivered: readonly DeliveryFile[],
  draft: readonly ProjectFile[],
  applyData: readonly ProjectFile[],
): string[] {
  const sums = new Map(delivered.map((file) => [file.path, file.sha256]));
  const problems: string[] = [];
  const check = (prefix: string, shown: readonly ProjectFile[], strip: string): void => {
    for (const item of shown) {
      const path = `${prefix}/${item.path.startsWith(strip) ? item.path.slice(strip.length) : item.path}`;
      const sum = sums.get(path);
      if (sum === undefined) {
        problems.push(`показанный файл не доставлен: ${path}`);
      } else if (sum !== item.sha256) {
        problems.push(`сумма доставленного файла не равна показанной: ${path}`);
      }
    }
  };
  check("model", draft, "");
  check("kit", applyData, "apply-data/");
  return problems;
}

/** Базовая Версия модели в пакетах стоп-знаков и отчёте — суммой манифеста из
 *  ответа открытия: Версия модели отождествляется суммой, номеров нет. У нового
 *  Изменения модели базовой Версии модели нет. */
function baseVersionLine(): string {
  if (changeKind !== "changed") {
    return "у нового Изменения модели базовой Версии модели нет";
  }
  return baseManifestSha256 === undefined
    ? "базовая Версия модели не названа открытием"
    : `базовая Версия модели — сумма манифеста ${baseManifestSha256}`;
}

/** Опубликованная Версия модели в сообщениях — проект и сумма манифеста из
 *  ссылки; до публикации сумма не названа. Версия модели одна на проект. */
function publishedName(): string {
  return `Версия модели проекта ${consumerProject} (сумма манифеста ${publishedReference === undefined ? "не названа публикацией" : publishedReference.sha256})`;
}

// Потолок проходов: доработки по решению человека попытки не считают.
const ROUND_CAP = 12;
// Потолок числа строк расхождений одной Сверки 3 в отчёте.
const FINDING_CAP = 20;
// Liquibase запускает JVM и идёт к базе; сервер ждёт команду до 600 с — мосту
// добавлен запас на запуск node, обмен по HTTP и разбор ответа.
const LIQUIBASE_TIMEOUT_MS = 660_000;

const setupProblems: string[] = [];
if (originalIntent === "") {
  setupProblems.push("не задано Намерение — передайте аргумент intent: что нужно получить от Модели данных.");
}
if (model === "") {
  setupProblems.push("не задано имя модели — передайте аргумент model: имя модели в S3.");
}
if (consumerProject === "") {
  setupProblems.push("не задано имя проекта — передайте аргумент project: проект-потребитель в адресе S3 models/<project>/.");
} else if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(consumerProject)) {
  setupProblems.push(
    `имя проекта — один сегмент строчных латинских букв, цифр и дефисов — получено: ${consumerProject}`,
  );
}
if (destinationArg.startsWith("/") || destinationSegments.includes("..")) {
  setupProblems.push(
    `каталог назначения должен быть относительным путём без «..» внутри рабочего каталога запуска — получено: ${destinationArg}`,
  );
}

/** Отчёт «Запуск не начался»: ни один Инструмент формирования не вызван,
 *  каталог назначения не тронут. */
async function blockedReport(conclusion: string): Promise<WorkflowReport> {
  const blocked: WorkflowReport = {
    conclusion: `Запуск не начался: ${conclusion}`,
    findings: [],
    verified: [],
    notCovered: ["всё: запуск остановлен до формирования черновика"],
    delivery: { destination, delivered: false, model: 0, kit: 0, reason: "" },
  };
  await artifact.markdown("report", `# Запуск не начался\n\n${blocked.conclusion}\n`, {
    title: "Отчёт запуска",
    primary: true,
  });
  return blocked;
}

if (setupProblems.length === 0) {
  // Назначение проверяется до всякой работы — командой inspect моста: доставка в
  // корень модуля buf невозможна.
  try {
    const inspection = await runBridge(["inspect", destination]);
    if (inspection.exitCode !== 0) {
      setupProblems.push(`${tail(inspection.stderr, 2000)}\nЗадайте аргумент destination — другой каталог.`);
    }
  } catch (error) {
    const failure = errorMessage(error);
    setupProblems.push(`каталог назначения не проверен: ${failure}${spawnHint(failure)}`);
  }
}
if (setupProblems.length > 0) {
  return await blockedReport(setupProblems.join(" "));
}

// Намерение меняет только тот, кто его задал, — на стоп-знаке 1, в том же запуске.
let intent: string = originalIntent;

// Роль Аналитика: что он решает сам, а что решает за него Инструмент.
const ANALYST_ROLE =
  "Ты — LLM-агент в роли Аналитика в forge: по Намерению строишь черновик Модели данных — " +
  "proto-модуль моделируемого проекта. Что добавить решаешь ты в пределах Намерения; как оно записано " +
  "решает Инструмент формирования. Черновик меняешь только инструментами формирования по MCP — " +
  "по контракту ниже. Каталог проекта не меняешь. " +
  "Файлы proto руками не правишь и других файлов не создаёшь: черновик целиком остаётся записанным Инструментом. " +
  "Git не трогаешь: веток не создаёшь, ничего не коммитишь. " +
  "Если инструмент отказал — читай причину в stderr его результата и исправляй вызов, а не Намерение. " +
  "Если задание нельзя выполнить инструментами или оно противоречит само себе, " +
  "ничего не меняй и скажи об этом прямо, а не обходи.";

// Контракт инструментов формирования для задания Аналитика — выписка из docs/reference.md
// («Формирование модели», «MCP-сервер Инструментов») и спеки model-formation: меняться должен
// вместе с ними. Кроме справочника — то, что по нему не видно: порядок вызовов, расшифровка
// отказов и граница Инструмента. Вызовы примера проверены запуском через мост-файл
// (изменение model-change-v2-bridge, задача 2.3).
const FORMATION_TOOL_CONTRACT = [
  "КОНТРАКТ ИНСТРУМЕНТОВ ФОРМИРОВАНИЯ — полный: работай по нему.",
  "",
  "ВЫЗОВ. Инструмент — один вызов MCP; каталог проекта — аргумент project. Путь к инструментам — любой MCP-клиент: " +
    "нативные инструменты MCP харнеса, когда сервер forge подключён к сеансу, иначе мост — файл .zcode/workflows/forge-bridge.mjs " +
    "рядом со сценарием, от рабочего каталога запуска:",
  `  node ${BRIDGE} call model_add_entity '{"project": "<проект>", "entity": "Customer"}'`,
  "  Аргументы — JSON-объект; лишние ключи и значения неверного типа отвергаются до выполнения. " +
    "Справки у инструментов нет.",
  "",
  "ПОРЯДОК — сначала то, на что ссылаются:",
  "  1. model_init {project} — один раз, только пока в проекте нет ни buf.yaml, ни proto/; " +
    "     пространство имён модуля выводится из записи рабочего каталога: файл модели — " +
    "     proto/<проект>/<модель>/v1/<модель>.proto, пакет — <проект>.<модель>.v1; " +
    "несуществующий каталог создаст сам.",
  "  2. model_add_enum {project, enum, values} — по вызову на перечисление; значений не меньше одного.",
  "  3. model_add_entity {project, entity} — по вызову на Сущность. Идентификатор id Инструмент пишет сам.",
  "  4. model_add_attribute {project, entity, attribute, type, optional} — по вызову на Атрибут; " +
    "имя и тип Атрибута — двумя полями, обозначение <имя>:<тип> собирает сервер; без optional Атрибут обязательный.",
  "     model_add_enum_value {project, enum, value} — значение в существующее перечисление.",
  "  5. model_check {project} — Сверка 1; черновик готов, когда ответ «Нарушений нет.»",
  "Сущность или перечисление добавляются раньше Атрибута, который называет их типом. " +
    "Самоссылка допустима: model_add_entity Category, затем model_add_attribute с attribute parent, type Category и optional.",
  "",
  "ТИПЫ — закрытый словарь, других нет: string, int32, int64, float, double, bool, bytes, " +
    "Timestamp (дата и время), Date (дата), имя существующего перечисления, имя существующей Сущности — ссылка на неё. " +
    "Списков, map, вложенных структур, json и jsonb, datetime, uint* в словаре нет.",
  "",
  "ИМЕНА — латиницей. Сущность и перечисление — PascalCase (Project, OrderStatus); Атрибут — snake_case (customer, created_at); " +
    "значение перечисления — верхним регистром через подчёркивание, без префикса (NEW, IN_PROGRESS): префикс ORDER_STATUS_ добавит Инструмент. " +
    "Timestamp и Date — обозначения типов, именами не станут. " +
    "Имена Сущностей и перечислений уникальны во всём модуле: имя, занятое в пакете другой модели проекта, — отказ «имя занято». " +
    "Слова Намерения переводи английскими словами: Проект → Project, Категория → Category. " +
    "Транслитерация (Proekt, Pokupatel) проходит проверку Инструмента, но даёт неверные имена.",
  "",
  "КОД ВЫХОДА — по нему следующее действие; код возврата и вывод команды — в результате вызова:",
  "  0 — выполнено: stdout называет записанный файл и элемент («записан proto/…/<модель>.proto: Customer.name — номер 2»). Следующий вызов.",
  "  1 — отказ: причина в stderr, ничего не записано. Читай причину так:",
  "      «тип вне словаря: <Имя>», где <Имя> — твоя Сущность или перечисление: их ещё нет в черновике — добавь их инструментом шага 2 или 3 и повтори Атрибут;",
  "      «Сущности <Имя> нет в черновике» — сначала model_add_entity;",
  "      «…уже есть» или «имя занято» — элемент создан раньше: пропускай и иди дальше;",
  "      «модуль уже есть» — model_init сделан раньше: продолжай без него;",
  "      «вне правила» — приведи имя к правилу выше.",
  "  2 — команда не смогла начаться: окружение (buf не найден). Если окружение недоступно — верни refusal.",
  "  3 — вызова не было: инструмент неизвестен, аргументы вне схемы или не JSON, путь вне корня, превышен предел, отказ сервера, " +
    "токен не задан или чужой, сервер недоступен. Причина в stderr: исправь вызов; если причина в окружении — верни refusal.",
  "",
  "ГРАНИЦА ИНСТРУМЕНТА — инструменты только добавляют. Удалить, переименовать или изменить существующее, " +
    "ввести ограничение (уникальность, проверка) или тип вне словаря Инструмент не может: попытка — отказ " +
    "с кодом 1 «тип вне словаря» или кодом 2 по схеме вызова. " +
    "Модуль может содержать пакеты других моделей проекта — их файлы не меняй: новые Сущности и перечисления " +
    "пиши в файл своей модели proto/<проект>/<модель>/v1/<модель>.proto. " +
    "Намерению или доработке нужно невыразимое — черновик оставь как есть и верни refusal: что именно невыразимо, " +
    "какой словарный вариант передаёт тот же смысл и что нужно от вызвавшего.",
  "",
  "ЧЕРНОВИК — состояние смотри инструментом чтения read_draft {project}: в ответе файлы каталога проекта; " +
    "buf.yaml — модуль создан, proto/**/<модель>.proto — Сущности, Атрибуты, перечисления. В доработке добавляй только недостающее.",
  "",
  "ПРИМЕР — образец вызовов для другого Намерения; вызовы этого запуска — свои, по Намерению задания. " +
    "<проект> — каталог проекта из задания. Намерение примера: «Покупатель: имя, дата рождения, заметка. " +
    "Заказ: Покупатель, статус (новое, оплачено, отменено), заметка, время создания. Категория: родительская Категория».",
  "  Новая модель начинается с model_init — пространство имён выводится из записи рабочего каталога:",
  `  node ${BRIDGE} call model_init '{"project": "<проект>"}'`,
  "  далее:",
  `  node ${BRIDGE} call model_add_enum '{"project": "<проект>", "enum": "OrderStatus", "values": ["NEW", "PAID"]}'`,
  `  node ${BRIDGE} call model_add_entity '{"project": "<проект>", "entity": "Customer"}'`,
  `  node ${BRIDGE} call model_add_entity '{"project": "<проект>", "entity": "Order"}'`,
  `  node ${BRIDGE} call model_add_entity '{"project": "<проект>", "entity": "Category"}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Customer", "attribute": "name", "type": "string"}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Customer", "attribute": "birth_date", "type": "Date"}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Customer", "attribute": "note", "type": "string", "optional": true}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Order", "attribute": "customer", "type": "Customer"}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Order", "attribute": "status", "type": "OrderStatus"}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Order", "attribute": "note", "type": "string", "optional": true}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Order", "attribute": "created_at", "type": "Timestamp"}'`,
  `  node ${BRIDGE} call model_add_attribute '{"project": "<проект>", "entity": "Category", "attribute": "parent", "type": "Category", "optional": true}'`,
  `  node ${BRIDGE} call model_add_enum_value '{"project": "<проект>", "enum": "OrderStatus", "value": "CANCELLED"}'`,
  `  node ${BRIDGE} call model_check '{"project": "<проект>"}'`,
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
  "коммит и слияние у проекта-потребителя — вне процесса: решает сам проект",
  "Сверка 2 для OpenSearch статическая: штатного dry-run у цели нет",
  "возобновление остановленного запуска подставляет записанные результаты: свежая подготовка, Накат и Сверка 3 — только новым запуском",
];
const findings: Finding[] = [];
if (insecureTls) {
  notCovered.push("проверка сертификата OpenSearch отключена аргументом запуска insecure_tls — исключение из решения 15 ADR о Сверке Модели из базы данных");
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
  return (
    `Сформируй черновик Модели данных по Намерению инструментами формирования по MCP — по контракту из твоего задания.\n` +
    `Каталог моделируемого проекта — путь от корня forge: ${modelProject}\n` +
    `${state}\n` +
    `Намерение: ${intent}\n` +
    `Ход работы: 1) посмотри текущий черновик инструментом чтения read_draft с аргументом project: ${modelProject} — ` +
    `buf.yaml в ответе означает, что модуль создан, proto/**/<модель>.proto — Сущности и перечисления; ` +
    `2) реши, какие Сущности, Атрибуты и перечисления выражают Намерение, и назови их английскими именами; ` +
    `3) выполни вызовы в порядке контракта, каждый проверяя по коду выхода; 4) заверши инструментом model_check.\n` +
    `Готово, когда model_check ответил «Нарушений нет.» и у каждого элемента Намерения есть Сущность, Атрибут или перечисление. ` +
    `Если задание нельзя выполнить инструментами или оно противоречит само себе — ничего не меняй и опиши причину в refusal. ` +
    `Иначе верни changed — менял ли черновик в этот раз, commands — выполненные вызовы моста, по одной в строке, как выполнены, ` +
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
// Проверочную базу данных тронули в этом запуске — очистка в конце обязательна.
let verificationTouched: boolean = false;
// Открытие Изменения модели: вид, сумма манифеста базовой Версии модели,
// идентификатор, путь комплекта базовой Версии модели — у изменённого Изменения модели.
let changeId: string = "";
let changeKind: "new" | "changed" = "new";
let baseManifestSha256: string | undefined = undefined;
let baseKitDir: string | undefined = undefined;
// Рабочий каталог запуска открыт — в конце запуска убирается.
let workDirOpened: boolean = false;
// Убран ли рабочий каталог запуска: true — убран, false — не убран, undefined — не открывался.
let workDirCleaned: boolean | undefined = undefined;
// Публикация: ссылка на Версию модели — мосту доставки и в отчёт; Версия
// модели отождествляется суммой манифеста из ссылки.
let publishedReference: VersionReference | undefined = undefined;
// Что сказали согласующие — дословно, для принятого исхода.
let acceptedStatement: string = "";
// Материал стоп-знаков — доставленное сверяется с ним.
let draftListing: ProjectFile[] = [];
let applyListing: ProjectFile[] = [];
// Доставка: состояние к отчёту — до принятия каталог назначения процесс не трогает.
let deliveryState: DeliveryState = { destination, delivered: false, model: 0, kit: 0, reason: "" };
// До формирования дошёл запуск или остановился на старте.
let started: boolean = false;

try {
  phase("Проверить условия запуска");
  const pingRun = await call("verification_database_ping", {
    database,
    index_prefix: indexPrefix,
    insecure_tls: insecureTls,
  });
  log("Доступность Проверочной базы данных проверена инструментом verification_database_ping");
  if (pingRun.exitCode !== 0) {
    return await blockedReport(
      `Проверочная база данных недоступна.\n${tail(pingRun.stderr, 2000)}\n` +
        "Поднимите службы окружения задачей mise run env-up. Если причина — самоподписанный сертификат OpenSearch, " +
        "аргумент запуска insecure_tls=true отключает проверку сертификата: это исключение из решения 15 ADR о Сверке, " +
        "и оно требует согласия вызвавшего.",
    );
  }

  phase("Открыть Изменение модели");
  const openRun = await call("model_versioning_open", { project: consumerProject, model });
  if (openRun.exitCode !== 0) {
    return await blockedReport(
      `Изменение модели не открыто — ${tail(openRun.stderr, 2000) === "" ? `код ${openRun.exitCode}` : tail(openRun.stderr, 2000)}`,
    );
  }
  const opened = parseOpened(openRun.stdout);
  if (opened === undefined) {
    return await blockedReport(`открытие Изменения модели не назвало рабочий каталог — ${tail(openRun.stdout, 2000)}`);
  }
  modelProject = opened.workDir;
  changeId = opened.changeId;
  changeKind = opened.kind;
  baseManifestSha256 = opened.baseManifestSha256;
  baseKitDir = opened.baseKitDir;
  workDirOpened = true;
  verifiedLatest("Открытие Изменения модели", "инструмент model_versioning_open", openRun.exitCode);
  note(
    attempt,
    "Открытие Изменения модели",
    changeKind === "changed" ? `вид: изменённое, ${baseVersionLine()}` : "вид: новое",
  );

  // Назначение не пересекается с рабочим каталогом: доставка внутрь рабочего
  // каталога мешала бы его очистке. Отказ — до всякой работы, каталог убирается.
  if (isInsideDirectory(destination, modelProject)) {
    const cleaned = await call("model_versioning_clean", { project: modelProject });
    note(
      attempt,
      "Очистка рабочего каталога",
      cleaned.exitCode === 0 ? "рабочий каталог убран" : `код ${cleaned.exitCode}`,
    );
    workDirOpened = false;
    workDirCleaned = cleaned.exitCode === 0;
    return await blockedReport(
      `каталог назначения ${destination} совпадает с рабочим каталогом запуска или лежит внутри него — задайте другой destination.` +
        (cleaned.exitCode === 0 ? "" : ` Рабочий каталог не убран — ${tail(cleaned.stderr, 500)}`),
    );
  }

  started = true;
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
          ? `черновик изменён (вызовов: ${formed.commands.length})`
          : "по Намерению добавить нечего",
    );
    if (formed.refusal !== "") {
      reason = `Не доведено: Аналитик не смог сформировать черновик. ${formed.refusal}`;
      break;
    }

    phase("Шаг 1. Сверка 1 — проверить черновик");
    let check1 = await call("model_check", { project: modelProject });
    note(attempt, "Сверка 1", check1.exitCode === 0 ? "нарушений нет" : `код ${check1.exitCode}`);
    for (let fix = 0; fix < ROUND_CAP && check1.exitCode === 1; fix++) {
      if (attempt + 1 > maxAttempts) break;
      attempt += 1;
      rework = `${rework === "" ? "" : `${rework}\n`}Сверка 1 не прошла — черновик исправлен: ${tail(check1.stderr, 1500)}`;
      reworkByAgent = true;
      await analyst.ask(
        `Сверка 1 не прошла. Исправь черновик инструментами формирования по MCP — в пределах Намерения.\n${tail(check1.stderr, 4000)}`,
      );
      check1 = await call("model_check", { project: modelProject });
      note(attempt, "Сверка 1", check1.exitCode === 0 ? "нарушений нет после исправления" : `код ${check1.exitCode}`);
    }
    verifiedLatest("Сверка 1", "инструмент model_check", check1.exitCode);
    if (check1.exitCode !== 0) {
      if (check1.exitCode === 2) {
        reason = `Не доведено: Сверка 1 не смогла выполниться — ошибка окружения.\n${tail(check1.stderr, 2000)}`;
      } else if (attempt + 1 > maxAttempts) {
        reason = `Не доведено: гейт закрыт — автоматические доработки израсходовали ${count(["попытку", "попытки", "попыток"], maxAttempts)}, Сверка 1 не проходит.\n${tail(check1.stderr, 2000)}`;
      } else {
        reason = `Не доведено: Сверка 1 не проходит.\n${tail(check1.stderr, 2000)}`;
      }
      break;
    }

    // Сверка 1 проходит и на пустом каталоге: без модуля показывать нечего.
    draftListing = await readFiles("read_draft");
    if (!draftListing.some((item) => item.path === "buf.yaml")) {
      reason = "Не доведено: Аналитик не создал модуль модели — инструмент read_draft не вернул buf.yaml.";
      break;
    }

    // Запись черновика — Сверка 1 прошла: материал стоп-знака 1 равен записанному в S3.
    const savedFirst = await call("model_versioning_save", { project: modelProject });
    note(attempt, "Запись черновика", savedFirst.exitCode === 0 ? "черновик записан в S3" : `код ${savedFirst.exitCode}`);
    verifiedLatest("Запись черновика после Сверки 1", "инструмент model_versioning_save", savedFirst.exitCode);
    if (savedFirst.exitCode !== 0) {
      reason = `Не доведено: черновик не записан — инструмент model_versioning_save отказал.\n${tail(savedFirst.stderr, 2000)}`;
      break;
    }

    // Черновик вызывающему показывает содержимое инструмента чтения, а не путь
    // от субагента. Путь файла модели строится из аргументов запуска —
    // proto/<project>/<model>/v1/<model>.proto, дефисы имён — подчёркивания:
    // путь детерминирован, поиск по суффиксу не нужен.
    const segment = (value: string) => value.replace(/-/g, "_");
    const modelFile = `proto/${segment(consumerProject)}/${segment(model)}/v1/${segment(model)}.proto`;
    const modelFiles = draftListing.filter((item) => item.path === modelFile);
    draftPath = modelFiles.length > 0 ? `${modelProject}/${modelFile}` : "";
    const draftDigest = modelFiles.map((item) => item.content).join("\n");
    if (draftPath !== "") {
      try {
        await artifact.markdown(
          "draft",
          `${modelFiles.map((item) => `## ${modelProject}/${item.path}\n\n\`\`\`proto\n${item.content}\n\`\`\``).join("\n\n")}\n`,
          { title: "Черновик Модели данных" },
        );
      } catch {
        notCovered.push("черновик не опубликован: артефакт draft не создан");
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
          ? "Черновик изменён вызовами Инструментов формирования по MCP и прошёл Сверку 1."
          : "Черновик в этот раз не менялся — в черновике уже есть всё, что Аналитик выводит из Намерения; Сверка 1 пройдена.") +
        `\nЧто делал Аналитик в этот раз: ${formationSummary}\n` +
        `Вызовы Аналитика в этот раз (${formed.commands.length}):\n${tail(formed.commands.join("\n"), 3000)}\n` +
        `Покажи вызвавшему прото — то, что получилось из Намерения. Прото черновика вернул инструмент read_draft` +
        `${draftPath === "" ? "" : ` (главный — ${draftPath})`}:\n${tail(draftDigest, 12000)}\n` +
        `Изложи их перечнем: Сущности с Атрибутами, перечисления со значениями, ссылки.\n` +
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
    // Изменённое Изменение модели: вывод получает путь комплекта базовой
    // Версии модели — выводятся только дополнения к уже сгенерированному.
    const output = await call("model_apply_data_output", {
      project: modelProject,
      ...(baseKitDir === undefined ? {} : { base_kit: baseKitDir }),
    });
    note(attempt, "Вывод данных наката", output.exitCode === 0 ? "данные наката выведены" : `код ${output.exitCode}`);
    verifiedLatest("Вывод данных наката", "инструмент model_apply_data_output", output.exitCode);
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
    applyListing = await readFiles("read_apply_data");
    const rootChangelog = applyListing.find((item) => item.path === "apply-data/changelogs/root-changelog.xml");
    if (rootChangelog === undefined) {
      reason = "Не доведено: черновик пуст — в модели нет Сущностей, выводить нечего.";
      break;
    }

    // Запись черновика — данные наката выведены: материал стоп-знака 2 равен записанному в S3.
    const savedSecond = await call("model_versioning_save", { project: modelProject });
    note(attempt, "Запись черновика", savedSecond.exitCode === 0 ? "черновик записан в S3" : `код ${savedSecond.exitCode}`);
    verifiedLatest("Запись черновика после вывода Данных наката", "инструмент model_versioning_save", savedSecond.exitCode);
    if (savedSecond.exitCode !== 0) {
      reason = `Не доведено: черновик не записан — инструмент model_versioning_save отказал.\n${tail(savedSecond.stderr, 2000)}`;
      break;
    }

    // Стоп-знаки 2 и 3 получают данные наката этим же дайджестом — чтения каталога субагентом нет.
    const applyDigest = `${applyListing.map((item) => `## ${modelProject}/${item.path}\n\n${item.content}`).join("\n\n")}\n`;
    try {
      await artifact.markdown(
        "changelog",
        `## ${modelProject}/apply-data/changelogs/root-changelog.xml\n\n\`\`\`xml\n${rootChangelog.content}\n\`\`\`\n`,
        { title: "Данные наката: корневой changelog" },
      );
      // Один артефакт на вид: changeset-файлы публикуются содержимым одним артефактом.
      const sqlFiles = applyListing.filter(
        (item) => item.path.startsWith("apply-data/changelogs/objects/") && item.path.endsWith(".sql"),
      );
      if (sqlFiles.length === 0) {
        notCovered.push("changeset-файлы не опубликованы: их нет в ответе read_apply_data");
      } else {
        await artifact.markdown(
          "changelog-objects",
          `${sqlFiles.map((item) => `## ${modelProject}/${item.path}\n\n\`\`\`sql\n${item.content}\n\`\`\``).join("\n\n")}\n`,
          { title: `Данные наката: changeset-файлы (${sqlFiles.length})` },
        );
      }
    } catch {
      notCovered.push("данные наката не опубликованы: артефакты не созданы");
    }

    phase("Шаг 2. Подготовить Проверочную базу данных");
    verificationTouched = true;
    // Изменённое Изменение модели: подготовка приводит цель к базовой
    // Версии модели — дополнения репетируются на её состоянии.
    const prepared = await call("verification_database_prepare", {
      database,
      index_prefix: indexPrefix,
      ...(baseKitDir === undefined ? {} : { base_kit: baseKitDir }),
      ...(insecureTls === undefined ? {} : { insecure_tls: insecureTls }),
    });
    note(attempt, "Подготовка Проверочной базы данных", prepared.exitCode === 0 ? "пустая база готова" : `код ${prepared.exitCode}`);
    verifiedLatest("Подготовка Проверочной базы данных", "инструмент verification_database_prepare", prepared.exitCode);
    if (prepared.exitCode !== 0) {
      reason = `Не доведено: Проверочную базу данных не удалось подготовить.\n${tail(prepared.stderr, 2000)}`;
      break;
    }

    phase("Шаг 2. Сверка 2 — проверить применимость данных наката");
    // Изменённое Изменение модели: Сверка 2 получает базовый комплект —
    // применимость дополнений проверяется на цели базовой Версии модели.
    const check2 = await call(
      "model_apply_data_check",
      {
        project: modelProject,
        database,
        index_prefix: indexPrefix,
        ...(baseKitDir === undefined ? {} : { base_kit: baseKitDir }),
        insecure_tls: insecureTls,
      },
      { timeoutMs: LIQUIBASE_TIMEOUT_MS },
    );
    const check2Passed = check2.exitCode === 0;
    note(attempt, "Сверка 2", check2Passed ? "данные наката применимы" : `код ${check2.exitCode}`);
    verifiedLatest("Сверка 2", "инструмент model_apply_data_check", check2.exitCode);
    if (check2.exitCode === 2) {
      reason = `Не доведено: Сверка 2 не смогла выполниться.\n${tail(check2.stderr, 2000)}`;
      break;
    }

    phase("Стоп-знак 2. Показать результат Сверки 2 и данные наката");
    const deltaLine =
      baseKitDir === undefined
        ? ""
        : `Изменённое Изменение модели: ${baseVersionLine()}. Выведены только дополнения к уже сгенерированному; ` +
          `подготовка привела Проверочную базу данных к базовой Версии модели — применимость проверена на её состоянии.\n`;
    const second = await stopTwo.ask<StopDecision>(
      `Стоп-знак 2 — попытка ${attempt}. Данные наката выведены; Сверка 2 ${check2Passed ? "пройдена" : "НЕ пройдена"}.\n` +
        `${deltaLine}${reworkLine}` +
        `Покажи вызвавшему результат Сверки 2 — что будет применено:\n${tail(check2.stdout, 8000)}\n` +
        `${check2Passed ? "" : `Причины отказа:\n${tail(check2.stderr, 4000)}\n`}` +
        `И сами данные наката — корневой changelog, файлы changeset и Index JSON${baseKitDir === undefined ? "" : ", у существующих индексов — дополнения mapping"} — их вернул инструмент read_apply_data:\n${tail(applyDigest, 12000)}\nИзложи их. ` +
        `Для OpenSearch проверка статическая: Index JSON разбирается, штатного dry-run у цели нет.\n` +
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
    const applied = await call(
      "verification_database_apply",
      { project: modelProject, database, index_prefix: indexPrefix, insecure_tls: insecureTls },
      { timeoutMs: LIQUIBASE_TIMEOUT_MS },
    );
    note(attempt, "Накат", applied.exitCode === 0 ? "данные наката применены ко всем целям" : `код ${applied.exitCode}`);
    verifiedLatest("Накат", "инструмент verification_database_apply", applied.exitCode);
    if (applied.exitCode !== 0) {
      reason = `Не доведено: Накат не удался.\n${tail(applied.stderr, 2000)}`;
      break;
    }

    phase("Шаг 3. Сверка 3 — сравнить Модель из базы данных с черновиком");
    // Нужны обе цели: до принятия процесс доходит, только когда прошли все.
    const [verifyPg, verifyOs] = await Promise.all([
      call("model_db_verify", { project: modelProject, target: "postgresql", database }),
      call("model_db_verify", { project: modelProject, target: "opensearch", index_prefix: indexPrefix, insecure_tls: insecureTls }),
    ]);
    verifyPgLine = `цель postgresql — код ${verifyPg.exitCode}: ${tail(verifyPg.stdout, 4000)}`;
    verifyOsLine = `цель opensearch — код ${verifyOs.exitCode}: ${tail(verifyOs.stdout, 4000)}`;
    note(attempt, "Сверка 3", `postgresql: код ${verifyPg.exitCode}; opensearch: код ${verifyOs.exitCode}`);
    verifiedLatest("Сверка 3, postgresql", "инструмент model_db_verify (postgresql)", verifyPg.exitCode);
    verifiedLatest("Сверка 3, opensearch", "инструмент model_db_verify (opensearch)", verifyOs.exitCode);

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
            evidence: `инструмент model_db_verify (${target}): код 1`,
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
      rework = `Сверка 3 нашла расхождения — в базе данных получилось не то, что описано в черновике. Разберись и исправь черновик инструментами формирования по MCP — в пределах Намерения.\n${verifyPgLine}\n${verifyOsLine}`;
      reworkByAgent = true;
      continue;
    }
    if (findings.length > 0) {
      // Прежние расхождения опубликованы по мере — отметка, что они устранены.
      const resolved: Finding = {
        where: `Сверка 3, попытка ${attempt}`,
        what: "Расхождения прежних попыток устранены: Модель из базы данных равна черновику.",
        evidence: "инструмент model_db_verify: код 0 по обеим целям",
        status: "verified",
        severity: "low",
      };
      report(resolved);
      findings.length = 0;
    }
    notCovered.push("Сверка 3 по цели opensearch не выражает перечисления, ссылки и обязательность — они подтверждены только целью postgresql");

    phase("Стоп-знак 3. Передать пакет на согласование");
    const kindLine = changeKind === "changed" ? "изменённое" : "новое";
    const baseLine = baseVersionLine();
    const approval = await stopThree.ask<PartyVerdict>(
      `Стоп-знак 3 — согласование Изменения модели. Сверка 3 пройдена по обеим целям: в Проверочной базе данных получилось то, что описано в черновике.\n` +
        `Пакет для согласования:\n` +
        `1. Вид Изменения модели: ${kindLine}; ${baseLine}. Идентификатор Изменения модели: ${changeId}.\n` +
        `2. Результат Сверки 3: ${verifyPgLine}; ${verifyOsLine}.\n` +
        `3. Данные наката — их вернул инструмент read_apply_data:\n${tail(applyDigest, 12000)}\nПеречисли их.\n` +
        `4. Черновик — прото вернул инструмент read_draft:\n${tail(draftDigest, 12000)}\n` +
        `5. После принятия Изменение модели публикуется Версией модели в S3, и Модель данных с комплектом Данных наката доставляются в каталог ${destination} рабочего каталога запуска: model/ и kit/.\n` +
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
      const [againPg, againOs] = await Promise.all([
        call("model_db_verify", { project: modelProject, target: "postgresql", database }),
        call("model_db_verify", { project: modelProject, target: "opensearch", index_prefix: indexPrefix, insecure_tls: insecureTls }),
      ]);
      verifiedLatest("Сверка 3 после согласования, postgresql", "инструмент model_db_verify (postgresql)", againPg.exitCode);
      verifiedLatest("Сверка 3 после согласования, opensearch", "инструмент model_db_verify (opensearch)", againOs.exitCode);
      if (againPg.exitCode !== 0 || againOs.exitCode !== 0) {
        reason =
          "Не доведено: черновик изменился за время согласования — люди приняли изменение по другому черновику. " +
          `Запустите снова.\npostgresql: ${tail(againPg.stdout, 2000)}\nopensearch: ${tail(againOs.stdout, 2000)}`;
        break;
      }

      // Публикуется принятый материал — равный повторно сверенному. Ссылка из
      // ответа идёт мосту доставки и в отчёт; доставка — последний шаг запуска,
      // после очисток, в конце этого сценария.
      phase("Опубликовать Версию модели");
      const publishRun = await call("model_versioning_publish", { project: modelProject }, { timeoutMs: LIQUIBASE_TIMEOUT_MS });
      note(
        attempt,
        "Публикация Версии модели",
        publishRun.exitCode === 0 ? "Версия модели опубликована в S3" : `код ${publishRun.exitCode}`,
      );
      verifiedLatest("Публикация Версии модели", "инструмент model_versioning_publish", publishRun.exitCode);
      if (publishRun.exitCode !== 0) {
        reason = `Не доведено: Версия модели не опубликована — инструмент model_versioning_publish отказал.\n${tail(publishRun.stderr, 2000)}`;
        break;
      }
      const published = parsePublished(publishRun.stdout);
      if (published === undefined) {
        reason = `Не доведено: публикация не назвала Версию модели и ссылку — ${tail(publishRun.stdout, 2000)}`;
        break;
      }
      publishedReference = published.reference;
      acceptedStatement = verbatim;
      outcome = "accepted";
      reason = `${verbatim}${publishedName()} опубликована в S3.`;
    } else if (anyRejected) {
      outcome = "rejected";
      reason = `${verbatim}Черновик остаётся как есть.`;
    } else if (unknownSides.length > 0) {
      reason = `Не доведено: не получено решение ${unknownSides.join(" и ")}. ${spoken}`;
    } else {
      reason = `Не доведено: обе стороны сообщили о принятии, но решение не записано словами — по строке на сторону. ${spoken}`;
    }
    break;
  }
  if (started && reason === "") {
    reason = `Не доведено: превышен предел проходов — ${ROUND_CAP}.`;
  }
} catch (error) {
  outcome = "not_completed";
  const failure = errorMessage(error);
  reason = `Не доведено: сбой сценария — ${failure}${spawnHint(failure)}`;
}

// Очистка Проверочной базы данных — в конце запуска, коснувшегося её, при любом исходе.
if (verificationTouched) {
  phase("Очистить Проверочную базу данных");
  try {
    const cleaned = await call("verification_database_clean", {
      database,
      index_prefix: indexPrefix,
      insecure_tls: insecureTls,
    });
    note(attempt, "Очистка Проверочной базы данных", cleaned.exitCode === 0 ? "Проверочная база данных пустая" : `код ${cleaned.exitCode}`);
    if (cleaned.exitCode !== 0) {
      notCovered.push(`Очистка Проверочной базы данных не выполнена — код ${cleaned.exitCode}: ${tail(cleaned.stderr, 500)}`);
    }
  } catch (error) {
    notCovered.push(`Очистка Проверочной базы данных не выполнена: ${errorMessage(error)}`);
  }
}

// Очистка рабочего каталога запуска — в конце запуска при любом исходе, если
// Изменение модели было открыто. Неудача — в отчёт, исход не меняет.
if (workDirOpened) {
  phase("Очистить рабочий каталог запуска");
  try {
    const cleanedWork = await call("model_versioning_clean", { project: modelProject });
    note(attempt, "Очистка рабочего каталога", cleanedWork.exitCode === 0 ? "рабочий каталог убран" : `код ${cleanedWork.exitCode}`);
    workDirCleaned = cleanedWork.exitCode === 0;
    if (cleanedWork.exitCode !== 0) {
      notCovered.push(`рабочий каталог запуска не убран — код ${cleanedWork.exitCode}: ${tail(cleanedWork.stderr, 500)}`);
    }
  } catch (error) {
    notCovered.push(`рабочий каталог запуска не убран: ${errorMessage(error)}`);
  }
}

// Доставка — последний шаг запуска: после публикации и очисток. Она читает из
// S3 по ссылке и не зависит от машины forge; после неё процесс не вызывает
// больше ни одного Инструмента — только отчёт. Отказ доставки после публикации
// оставляет у потребителя ссылку: комплект скачивается позже, без нового запуска.
if (outcome === "accepted" && publishedReference !== undefined) {
  phase("Доставить принятое Изменение модели в проект");
  try {
    deliveryState = { destination, delivered: false, model: 0, kit: 0, reason: "доставка не завершилась — сбой сценария" };
    const delivery = await deliver(publishedReference);
    if (!delivery.delivered) {
      const why = `код ${delivery.exitCode}: ${delivery.reason}`;
      deliveryState = { destination, delivered: false, model: 0, kit: 0, reason: why };
      note(attempt, "Доставка в проект", `не доставлено, код ${delivery.exitCode}`);
      verifiedLatest("Доставка в проект", `мост deliver в ${destination}`, delivery.exitCode);
      outcome = "not_completed";
      reason =
        `Не доведено: Изменение модели принято и опубликовано — ${publishedName()}, — но комплект не доставлен в ${destination}: ${why}\n` +
        `Комплект скачивается из S3 по ссылке позже, без нового запуска: ${JSON.stringify(publishedReference)}`;
    } else {
      // Доставленное равно показанному: суммы сверяются с ответами инструментов
      // чтения на стоп-знаках — иначе люди приняли изменение по другому материалу.
      const mismatches = deliveryMismatches(delivery.files, draftListing, applyListing);
      const inModel = delivery.files.filter((file) => file.source === "model").length;
      const inKit = delivery.files.length - inModel;
      deliveryState = { destination, delivered: mismatches.length === 0, model: inModel, kit: inKit, reason: "" };
      verifiedLatest("Доставка в проект", `мост deliver в ${destination}`, 0);
      note(
        attempt,
        "Доставка в проект",
        `${count(["файл", "файла", "файлов"], delivery.files.length)} в ${destination}${mismatches.length === 0 ? "" : ", расхождение с показанным"}`,
      );
      if (mismatches.length > 0) {
        deliveryState = { ...deliveryState, reason: "доставленное разошлось с материалом стоп-знаков" };
        for (const what of mismatches) {
          const finding: Finding = {
            where: `Доставка в ${destination}, попытка ${attempt}`,
            what,
            evidence: "мост deliver: код 0; сверка сумм с ответами read_draft и read_apply_data",
            status: "verified",
            severity: "high",
          };
          findings.push(finding);
          report(finding);
        }
        outcome = "not_completed";
        reason =
          `Не доведено: Изменение модели принято и опубликовано — ${publishedName()}, — но доставленное в ${destination} разошлось с материалом стоп-знаков: люди приняли изменение по другому материалу.\n` +
          `${mismatches.slice(0, FINDING_CAP).join("\n")}\nКомплект скачивается из S3 по ссылке позже, без нового запуска: ${JSON.stringify(publishedReference)}`;
      } else {
        // Карточка инструкции комплекта — независимая от моста проверка, что файл
        // есть в назначении: она читает рабочий каталог запуска.
        let kitCardPublished = true;
        try {
          await artifact.file("kit", `${destination}/kit/README.md`, { title: "Комплект Данных наката — инструкция" });
        } catch {
          kitCardPublished = false;
        }
        if (!kitCardPublished) {
          deliveryState = { ...deliveryState, delivered: false, reason: "карточка инструкции комплекта не опубликована" };
          outcome = "not_completed";
          reason = `Не доведено: Изменение модели принято и комплект записан в ${destination}, но карточка инструкции комплекта не опубликована — файла нет в каталоге назначения.`;
        } else {
          notCovered.push("накат комплекта в настоящую базу данных — вне процесса: комплект проверен Накатом только в Проверочной базе данных");
          outcome = "accepted";
          reason =
            `${acceptedStatement}${publishedName()} опубликована в S3; Модель данных и комплект Данных наката доставлены в ${destination}. ` +
            "Коммит и слияние у проекта-потребителя — вне процесса: решает сам проект.";
        }
      }
    }
  } catch (error) {
    outcome = "not_completed";
    const failure = errorMessage(error);
    reason = `Не доведено: доставка не смогла выполниться — ${failure}${spawnHint(failure)}`;
  }
}

phase("Собрать отчёт запуска");
if (draftPath === "" && started) {
  const segment = (value: string) => value.replace(/-/g, "_");
  notCovered.push(
    `черновик не найден: read_draft не вернул файл модели proto/${segment(consumerProject)}/${segment(model)}/v1/${segment(model)}.proto`,
  );
}

const headline =
  outcome === "accepted" ? "Изменение модели принято" : outcome === "rejected" ? "Изменение модели отклонено" : "Изменение модели не доведено";
const outcomeLine = outcome === "accepted" ? "принято" : outcome === "rejected" ? "отклонено" : "не доведено";
const intentLine =
  intent === originalIntent ? originalIntent : `${intent}\n\nУточнено на стоп-знаке 1 в этом запуске. Исходное Намерение: ${originalIntent}`;
// Изменение модели и публикация — как их назвали открытие и публикация.
const kindWord = changeKind === "changed" ? "изменённое" : "новое";
const changeLine =
  changeId === ""
    ? "не открыто"
    : changeKind === "changed"
      ? `${changeId} — вид ${kindWord}, ${baseVersionLine()}`
      : `${changeId} — вид ${kindWord}`;
const publicationLine =
  publishedReference === undefined
    ? "Версия модели не опубликована — до публикации запуск не дошёл"
    : `${publishedName()} в S3; ссылка: ${JSON.stringify(publishedReference)}`;
const workDirLine =
  workDirCleaned === undefined
    ? "не открывался"
    : `${modelProject} — ${workDirCleaned ? "убран" : "не убран: причина — в разделе «Что не проверено»"}`;
// Доставка в отчёте — по её состоянию: доставлено и сверено, не дошло или не доставлено.
const deliveryLine = deliveryState.delivered
  ? `Модель данных и комплект Данных наката доставлены в ${destination} и сверены мостом с манифестом модели, процессом — с материалом стоп-знаков: ` +
    `model/ — ${count(["файл", "файла", "файлов"], deliveryState.model)}, kit/ — ${count(["файл", "файла", "файлов"], deliveryState.kit)}. ` +
    "Карточка инструкции комплекта опубликована. Комплект остаётся у потребителя."
  : deliveryState.reason === ""
    ? `Каталог назначения ${destination} процесс не трогал: до доставки запуск не дошёл.`
    : `Принятого комплекта в ${destination} нет — ${deliveryState.reason}.`;
const reportLines: string[] = [
  `# ${headline}`,
  "",
  `Намерение: ${intentLine}`,
  "",
  `Модель: ${model}. Изменение модели: ${changeLine}.`,
  `Публикация: ${publicationLine}.`,
  `Рабочий каталог запуска: ${workDirLine}.`,
  `Каталог назначения: ${destination}. Попыток по гейту: использовано ${attempt} из ${maxAttempts}.`,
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
  "## Доставка в проект",
  "",
  deliveryLine,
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
  description: `Исход: ${outcomeLine}. Намерение доведено до схемы в Проверочной базе данных, принятое изменение — до Версии модели в S3 и комплекта в каталоге назначения, либо запуск остановлен раньше.`,
  primary: true,
});

const result: WorkflowReport = {
  conclusion: `${headline}. ${reason}`,
  findings,
  verified,
  notCovered,
  delivery: deliveryState,
};
return result;
