// Каталог инструментов сервера — семнадцать определений по таблице D4:
// строгие схемы zod, построители команд и пределы ожидания. Необязательные
// координаты попадают в команду только когда заданы — умолчания живут
// в команде. Имя и тип Атрибута приходят двумя полями и собираются
// в обозначение <имя>:<тип> здесь — неверно составленным оно быть не может.

import { z } from 'zod';
import type { ToolDefinition } from '../application/contracts.ts';
import type { ToolCall } from '../application/contracts.ts';
import type { ToolName } from '../domain/tool.ts';

/** Файлы команд Инструментов — относительно корня forge. */
const FORMATION_CLI = 'src/data-model/data-modeling/cli.ts';
const APPLY_CLI = 'src/data-model/apply/cli.ts';
const VERIFICATION_CLI = 'src/data-model/verification/cli.ts';
const VERSIONING_CLI = 'src/data-model/versioning/cli.ts';

const SHORT_TIMEOUT_MS = 120_000;
const LIQUIBASE_TIMEOUT_MS = 600_000;

/** Аргументы вызова, обращающегося к службам с сертификатом. */
const tlsArguments = {
  insecure_tls: z.boolean().optional(),
} as const;

/** Разбор строгой схемой; вне схемы — invalid с именем аргумента. */
function parse(schema: z.ZodType, args: unknown, build: (value: never) => ToolCall): ToolCall {
  const result = schema.safeParse(args);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue.path.length > 0 ? issue.path.join('.') : 'аргументы';
    return { kind: 'invalid', reason: `${where}: ${issue.message}` };
  }
  return build(result.data as never);
}

/** Определение каталога: определение порта и zod-схема для регистрации на MCP. */
export interface CatalogDefinition extends ToolDefinition {
  readonly inputSchema: z.ZodType;
}

/** Определение с общей схемой и построителем. */
function define(
  name: ToolName,
  title: string,
  description: string,
  schema: z.ZodType,
  build: (value: never) => ToolCall,
): CatalogDefinition {
  return {
    name,
    title,
    description,
    inputSchema: schema,
    parseArguments: (args: unknown): ToolCall => parse(schema, args, build),
  };
}

/** Строит команду; flag — необязательная координата «--флаг значение». */
function command(
  script: string,
  args: readonly string[],
  timeoutMs: number,
  options: { readonly insecureTls: boolean; readonly paths: readonly string[] },
): ToolCall {
  return { kind: 'command', command: { script, args, timeoutMs }, ...options };
}

/** Необязательная координата — в команде только когда задана. */
function optional(
  args: string[],
  flag: string,
  value: string | undefined,
): void {
  if (value !== undefined) {
    args.push(flag, value);
  }
}

export const TOOL_CATALOG: readonly CatalogDefinition[] = [
  define(
    'model_init',
    'Подготовить модуль модели',
    'Готовит модуль новой модели: buf.yaml, копию date.proto и файл модели — пространство имён выводится из записи рабочего каталога, аргумент пакета не нужен. Возвращает код возврата, stdout и stderr команды формирования.',
    z.strictObject({ project: z.string() }),
    (value: { project: string }) =>
      command(FORMATION_CLI, [value.project, 'init'], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'model_add_enum',
    'Добавить перечисление',
    'Пишет перечисление: нулевое значение и переданные — с 1 по порядку. Возвращает код возврата, stdout и stderr команды формирования.',
    z.strictObject({ project: z.string(), enum: z.string(), values: z.array(z.string()).min(1) }),
    (value: { project: string; enum: string; values: string[] }) =>
      command(FORMATION_CLI, [value.project, 'add-enum', value.enum, ...value.values], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'model_add_entity',
    'Добавить Сущность',
    'Пишет сообщения <Имя>Id и <Имя> с полем id. Возвращает код возврата, stdout и stderr команды формирования.',
    z.strictObject({ project: z.string(), entity: z.string() }),
    (value: { project: string; entity: string }) =>
      command(FORMATION_CLI, [value.project, 'add-entity', value.entity], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'model_add_attribute',
    'Добавить Атрибут',
    'Пишет поле Сущности; optional — Атрибут допускает NULL. Имя и тип приходят двумя полями и собираются в обозначение <имя>:<тип>. Возвращает код возврата, stdout и stderr команды формирования.',
    z.strictObject({
      project: z.string(),
      entity: z.string(),
      attribute: z.string(),
      type: z.string(),
      optional: z.boolean().optional(),
    }),
    (value: { project: string; entity: string; attribute: string; type: string; optional?: boolean }) => {
      const args = [value.project, 'add-attribute', value.entity, `${value.attribute}:${value.type}`];
      if (value.optional === true) {
        args.push('--optional');
      }
      return command(FORMATION_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      });
    },
  ),
  define(
    'model_add_enum_value',
    'Дописать значение перечисления',
    'Дописывает значение перечисления. Возвращает код возврата, stdout и stderr команды формирования.',
    z.strictObject({ project: z.string(), enum: z.string(), value: z.string() }),
    (value: { project: string; enum: string; value: string }) =>
      command(FORMATION_CLI, [value.project, 'add-enum-value', value.enum, value.value], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'model_check',
    'Сверка 1 черновика',
    'Проверяет черновик: buf lint, компиляция и правила формата Модели данных. Возвращает код возврата, stdout и stderr команды.',
    z.strictObject({ project: z.string() }),
    (value: { project: string }) =>
      command(FORMATION_CLI, [value.project, 'check'], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'model_apply_data_output',
    'Вывести данные наката',
    'Превращает Модель данных в Данные наката: Liquibase changelog для PostgreSQL, Index JSON для OpenSearch. С аргументом base_kit — каталогом комплекта базовой Версии модели — выводит только дополнения к уже сгенерированному. Возвращает код возврата и перечень записанных файлов.',
    z.strictObject({ project: z.string(), base_kit: z.string().optional() }),
    (value: { project: string; base_kit?: string }) => {
      const args = [value.project];
      optional(args, '--base-kit', value.base_kit);
      return command(APPLY_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: value.base_kit === undefined ? [value.project] : [value.project, value.base_kit],
      });
    },
  ),
  define(
    'model_apply_data_export',
    'Экспортировать комплект данных наката',
    'Собирает из выведенных Данных наката комплект для применения без forge. Каталог комплекта — внутри корня forge. С аргументом base_kit комплект накапливает changeset базовой Версии модели. Возвращает код возврата и место комплекта.',
    z.strictObject({ project: z.string(), dest: z.string(), base_kit: z.string().optional() }),
    (value: { project: string; dest: string; base_kit?: string }) => {
      const args = [value.project, 'export', '--dest', value.dest];
      optional(args, '--base-kit', value.base_kit);
      return command(APPLY_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: value.base_kit === undefined ? [value.project, value.dest] : [value.project, value.dest, value.base_kit],
      });
    },
  ),
  define(
    'model_apply_data_check',
    'Сверка 2 — применимость данных наката',
    'Проверяет применимость Данных наката к целям Проверочной базы данных без применения: проба Liquibase update-sql и статическая проверка Index JSON. Команда с Liquibase — предел ожидания 600 секунд.',
    z.strictObject({
      project: z.string(),
      database: z.string().optional(),
      index_prefix: z.string().optional(),
      base_kit: z.string().optional(),
      ...tlsArguments,
    }),
    (value: { project: string; database?: string; index_prefix?: string; base_kit?: string; insecure_tls?: boolean }) => {
      const args = [value.project, 'check-apply-data'];
      optional(args, '--database', value.database);
      optional(args, '--index-prefix', value.index_prefix);
      optional(args, '--base-kit', value.base_kit);
      return command(VERIFICATION_CLI, args, LIQUIBASE_TIMEOUT_MS, {
        insecureTls: value.insecure_tls === true,
        paths: value.base_kit === undefined ? [value.project] : [value.project, value.base_kit],
      });
    },
  ),
  define(
    'model_db_verify',
    'Сверка Модели из базы данных',
    'Сравнивает Модель из базы данных с черновиком по одной цели: postgresql или opensearch. Возвращает код возврата и отчёт сверки.',
    z.strictObject({
      project: z.string(),
      target: z.enum(['postgresql', 'opensearch']),
      database: z.string().optional(),
      index_prefix: z.string().optional(),
      ...tlsArguments,
    }),
    (value: {
      project: string;
      target: 'postgresql' | 'opensearch';
      database?: string;
      index_prefix?: string;
      insecure_tls?: boolean;
    }) => {
      const args = [value.project, '--target', value.target];
      optional(args, '--database', value.database);
      optional(args, '--index-prefix', value.index_prefix);
      return command(VERIFICATION_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: value.insecure_tls === true,
        paths: [value.project],
      });
    },
  ),
  define(
    'model_versioning_open',
    'Открыть Изменение модели',
    'Создаёт рабочий каталог запуска по проекту-потребителю и имени модели — модель записи, пакету, с которого начинается Изменение. Вид определяется по адресу проекта models/<project>/ в S3: в корне адреса есть манифест — Версия модели проекта опубликована — скачивает модуль со всеми пакетами проекта в каталог и комплект в base/kit/, Изменение модели открывается изменённым; манифеста нет — новым. Возвращает код возврата команды Версионирования и строку результата — путь рабочего каталога, идентификатор Изменения модели, вид и для изменённого сумму манифеста базовой Версии модели.',
    z.strictObject({ project: z.string(), model: z.string() }),
    (value: { project: string; model: string }) =>
      command(VERSIONING_CLI, ['open', '--project', value.project, '--model', value.model], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [],
      }),
  ),
  define(
    'model_versioning_save',
    'Записать черновик',
    'Записывает модуль модели и Данные наката рабочего каталога запуска в область Изменения модели в S3. Возвращает код возврата команды Версионирования и строку результата.',
    z.strictObject({ project: z.string() }),
    (value: { project: string }) =>
      command(VERSIONING_CLI, ['save', '--work', value.project], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'model_versioning_publish',
    'Опубликовать Версию модели',
    'Публикует принятый материал рабочего каталога запуска как новую Версию модели с комплектом Данных наката в S3. Возвращает код возврата и строку результата — модель, версию прото и ссылку на Версию модели: проект, модель, версию и сумму манифеста.',
    z.strictObject({ project: z.string() }),
    (value: { project: string }) =>
      command(VERSIONING_CLI, ['publish', '--work', value.project], LIQUIBASE_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'model_versioning_clean',
    'Убрать рабочий каталог запуска',
    'Удаляет рабочий каталог запуска, не трогая S3. Возвращает код возврата и строку результата команды Версионирования.',
    z.strictObject({ project: z.string() }),
    (value: { project: string }) =>
      command(VERSIONING_CLI, ['clean', '--work', value.project], SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: [value.project],
      }),
  ),
  define(
    'verification_database_ping',
    'Проверить службы Проверочной базы данных',
    'Проверяет, что PostgreSQL и OpenSearch отвечают и секреты заданы, ничего не меняя. Возвращает код возврата и вывод команды.',
    z.strictObject({ database: z.string().optional(), index_prefix: z.string().optional(), ...tlsArguments }),
    (value: { database?: string; index_prefix?: string; insecure_tls?: boolean }) => {
      const args = ['ping'];
      optional(args, '--database', value.database);
      optional(args, '--index-prefix', value.index_prefix);
      return command(APPLY_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: value.insecure_tls === true,
        paths: [],
      });
    },
  ),
  define(
    'verification_database_prepare',
    'Подготовить Проверочную базу данных',
    'Пересоздаёт базу PostgreSQL и удаляет индексы OpenSearch с префиксом — пустая Проверочная база данных. С аргументом base_kit приводит цель к базовой Версии модели: применяет комплект базовой Версии. Возвращает код возврата и вывод команды.',
    z.strictObject({ database: z.string().optional(), index_prefix: z.string().optional(), base_kit: z.string().optional(), ...tlsArguments }),
    (value: { database?: string; index_prefix?: string; base_kit?: string; insecure_tls?: boolean }) => {
      const args = ['prepare'];
      optional(args, '--database', value.database);
      optional(args, '--index-prefix', value.index_prefix);
      optional(args, '--base-kit', value.base_kit);
      return command(APPLY_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: value.insecure_tls === true,
        paths: value.base_kit === undefined ? [] : [value.base_kit],
      });
    },
  ),
  define(
    'verification_database_apply',
    'Накатить данные наката в Проверочную базу данных',
    'Применяет Данные наката каталога проекта ко всем целям: сначала Liquibase update, затем индекс по каждому Index JSON. Команда с Liquibase — предел ожидания 600 секунд.',
    z.strictObject({
      project: z.string(),
      database: z.string().optional(),
      index_prefix: z.string().optional(),
      ...tlsArguments,
    }),
    (value: { project: string; database?: string; index_prefix?: string; insecure_tls?: boolean }) => {
      const args = [value.project, 'apply'];
      optional(args, '--database', value.database);
      optional(args, '--index-prefix', value.index_prefix);
      return command(APPLY_CLI, args, LIQUIBASE_TIMEOUT_MS, {
        insecureTls: value.insecure_tls === true,
        paths: [value.project],
      });
    },
  ),
  define(
    'verification_database_clean',
    'Очистить Проверочную базу данных',
    'Удаляет базу PostgreSQL и индексы с префиксом и проверяет пустоту. Возвращает код возврата и вывод команды.',
    z.strictObject({ database: z.string().optional(), index_prefix: z.string().optional(), ...tlsArguments }),
    (value: { database?: string; index_prefix?: string; insecure_tls?: boolean }) => {
      const args = ['clean'];
      optional(args, '--database', value.database);
      optional(args, '--index-prefix', value.index_prefix);
      return command(APPLY_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: value.insecure_tls === true,
        paths: [],
      });
    },
  ),
  define(
    'read_draft',
    'Прочитать черновик',
    'Возвращает файлы черновика каталога проекта — модуль модели: buf.yaml, vendor/ и proto/ — с путями относительно проекта, размером, контрольной суммой SHA-256 и содержимым. Модуля нет — пустой перечень.',
    z.strictObject({ project: z.string() }),
    (value: { project: string }): ToolCall => ({ kind: 'read-draft', project: value.project }),
  ),
  define(
    'read_apply_data',
    'Прочитать данные наката',
    'Возвращает файлы Данных наката каталога проекта — корневой changelog, файлы changeset и Index JSON — с путями, размером, контрольной суммой и содержимым. Данных наката нет — пустой перечень.',
    z.strictObject({ project: z.string() }),
    (value: { project: string }): ToolCall => ({ kind: 'read-apply-data', project: value.project }),
  ),
  define(
    'read_apply_data_kit',
    'Прочитать комплект Данных наката',
    'Собирает комплект для применения без forge и возвращает результат команды экспорта документом: при коде 0 stdout несёт JSON с файлами комплекта — корневой changelog, файлы changeset, Index JSON, пакеты драйвера, манифест, инструкция и сценарий наката — их размером и контрольной суммой SHA-256; двоичные файлы — в contentBase64. С аргументом base_kit комплект накапливает changeset базовой Версии модели. Данные наката неполны — код 1, пакеты драйвера не подготовлены — код 2.',
    z.strictObject({ project: z.string(), base_kit: z.string().optional() }),
    (value: { project: string; base_kit?: string }) => {
      const args = [value.project, 'export', '--stdout'];
      optional(args, '--base-kit', value.base_kit);
      return command(APPLY_CLI, args, SHORT_TIMEOUT_MS, {
        insecureTls: false,
        paths: value.base_kit === undefined ? [value.project] : [value.project, value.base_kit],
      });
    },
  ),
];

/** Каталог как порт определений: перечень и поиск по имени. */
export const toolDefinitions = {
  list(): readonly ToolDefinition[] {
    return TOOL_CATALOG;
  },
  find(name: string): ToolDefinition | undefined {
    return TOOL_CATALOG.find((definition) => definition.name === name);
  },
};
