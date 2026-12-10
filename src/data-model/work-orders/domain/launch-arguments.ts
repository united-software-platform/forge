// Правила аргументов запуска Наряда (D5): аргументы совпадают с аргументами
// сохранённого Рабочего процесса `model-change` и уходят ему дословно.
// Неизвестный аргумент и значение вне правила отвергаются при создании;
// умолчания — как у процесса. Правила имён Проверочной базы данных — правила
// Наката, приведённые здесь по файлу процесса.

/** Имена аргументов запуска Рабочего процесса `model-change`. */
export const WORK_ORDER_ARGUMENT_NAMES = [
  'project',
  'package',
  'database',
  'index_prefix',
  'max_attempts',
  'insecure_tls',
] as const;

/** Умолчания аргументов запуска — как у процесса `model-change`. */
export const WORK_ORDER_ARGUMENT_DEFAULTS = {
  project: '.tmp/model-change',
  package: '',
  database: 'forge_verification',
  index_prefix: 'forge_verification_',
  max_attempts: 3,
  insecure_tls: false,
} as const;

/** Правило имени базы Проверочной базы данных (Накат). */
const DATABASE_PATTERN = /^forge_verification(_[a-z0-9_]+)?$/;

/** Правило префикса индексов Проверочной базы данных (Накат): умолчание
 *  процесса — forge_verification_ с замыкающим знаком _, суффикс — строчные
 *  буквы, цифры и дефис; всё после forge_verification_ — произвольный суффикс
 *  с замыкающим _. */
const INDEX_PREFIX_PATTERN = /^forge_verification(_[a-z0-9-]+)?_?$/;

/** Проверка Намерения и аргументов запуска при создании Наряда;
 *  undefined — ввод допустим. Возвращает аргументы с умолчаниями. */
export function resolveLaunchArguments(
  intent: unknown,
  argumentsInput: Readonly<Record<string, unknown>>,
): { readonly problem: string } | { readonly intent: string; readonly arguments: import('./work-order.ts').WorkOrderLaunchArguments } {
  const intentText = typeof intent === 'string' ? intent.trim() : '';
  if (intentText === '') {
    return { problem: 'Намерение пусто: передайте, что нужно получить от Модели данных' };
  }

  const resolved: Record<string, unknown> = { ...WORK_ORDER_ARGUMENT_DEFAULTS };
  for (const [name, value] of Object.entries(argumentsInput)) {
    if (!(WORK_ORDER_ARGUMENT_NAMES as readonly string[]).includes(name)) {
      return { problem: `неизвестный аргумент: ${name}; допустимы: ${WORK_ORDER_ARGUMENT_NAMES.join(', ')}` };
    }
    resolved[name] = value;
  }

  if (typeof resolved.project !== 'string' || resolved.project.trim() === '') {
    return { problem: 'аргумент project — непустой путь внутри workspace' };
  }
  if (resolved.project.includes('..')) {
    return { problem: 'аргумент project — путь внутри workspace без ..' };
  }
  if (typeof resolved.package !== 'string') {
    return { problem: 'аргумент package — строка, пустая для выбора пакета Аналитиком' };
  }
  if (typeof resolved.database !== 'string' || !DATABASE_PATTERN.test(resolved.database)) {
    return { problem: 'аргумент database — имя базы Проверочной базы данных: forge_verification или forge_verification_<суффикс из строчных букв, цифр и знака _>' };
  }
  if (typeof resolved.index_prefix !== 'string' || !INDEX_PREFIX_PATTERN.test(resolved.index_prefix)) {
    return { problem: 'аргумент index_prefix — префикс индексов Проверочной базы данных: forge_verification_, forge_verification или forge_verification_<суффикс>_' };
  }
  if (typeof resolved.max_attempts !== 'number' || !Number.isInteger(resolved.max_attempts) || resolved.max_attempts <= 0) {
    return { problem: 'аргумент max_attempts — целое положительное число' };
  }
  if (typeof resolved.insecure_tls !== 'boolean') {
    return { problem: 'аргумент insecure_tls — логическое значение' };
  }

  return {
    intent: intentText,
    arguments: {
      project: resolved.project,
      package: resolved.package,
      database: resolved.database,
      index_prefix: resolved.index_prefix,
      max_attempts: resolved.max_attempts,
      insecure_tls: resolved.insecure_tls,
    },
  };
}
