// Сеанс ZCode без интерфейса (D5, D12): контракт головному LLM-агенту —
// один модуль; команда вызова Agent CLI и модель — из окружения; личный
// файл провайдеров собирается на каждый запуск во временный каталог ОС
// с правами 0600 и удаляется супервизором при любом выходе. Формат вывода
// и запуска проверены на ZCode CLI 0.18.4 пробами p8 и p10.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkOrderRecord } from '../../domain/work-order.ts';

/** Переменная команды вызова Agent CLI — строка с пробелами, без оболочки. */
export const ZCODE_COMMAND_VARIABLE = 'WORK_ORDER_ZCODE_COMMAND';

/** Переменная модели сеанса; отступление — ZAI_MODEL_GLM_5_3. */
export const WORK_ORDER_MODEL_VARIABLE = 'WORK_ORDER_MODEL';

/** Контракт сеанса: три действия головного LLM-агента (D5). Форма проверена
 *  пробами p8 и p10. Аргументы процесса — дословно, токен в контракт
 *  не попадает. */
export function sessionContract(record: WorkOrderRecord): string {
  const argumentsJson = JSON.stringify(
    { intent: record.intent, ...record.arguments },
    null,
    2,
  );
  return `/workflow Наряд ${record.id}: Рабочий процесс изменения модели. Ты управляешь сеансом по контракту: люди тебе напрямую не отвечают, решение приходит через команду ожидания.

Шаг 1. Запусти СОХРАНЁННЫЙ процесс \`model-change\` инструментом CreateWorkflow с источником saved. Свой сценарий не пиши и сохранённый не меняй. Аргументы передай дословно, символ в символ:
${argumentsJson}

Шаг 2. Когда придёт уведомление об эскалации вопроса субагента (идентификатор вопроса вида dwfq-…), НЕ отвечай сам и не придумывай ответ. Запусти в фоне (run_in_background: true), не дожидаясь завершения, команду:
node src/data-model/work-orders/cli.ts decision await ${record.id} <идентификатор-вопроса>
подставив идентификатор вопроса из уведомления. Коды возврата: 0 — ответ получен и напечатан ровно; 1 — время ожидания истекло (запусти команду снова, вопрос остаётся открытым) или вопрос уже закрыт; 2 — Наряд не найден или аргументы не разобраны. Когда фоновая команда завершится, её вывод — это ответ вызвавшего. Передай его ДОСЛОВНО инструментом ResolveWorkflowQuestion с идентификатором вопроса из уведомления: ничего не менять, не добавлять и не пересказывать.

Шаг 3. Когда процесс завершится, ответь одним предложением: значение conclusion отчёта процесса дословно.`;
}

/** Аргументы запуска сеанса: контракт и режимы headless-запуска (D5). */
export function sessionLaunchArguments(record: WorkOrderRecord, forgeRoot: string): readonly string[] {
  return [
    '--prompt',
    sessionContract(record),
    '--cwd',
    forgeRoot,
    '--mode',
    'yolo',
    '--workflow-mode',
    'onDemand',
    '--output-format',
    'stream-json',
  ];
}

/** Разбор команды Agent CLI: переменная окружения по пробелам, без оболочки;
 *  умолчание — zcode (D12). */
export function zcodeCommandParts(env: NodeJS.ProcessEnv): readonly string[] {
  const raw = env[ZCODE_COMMAND_VARIABLE];
  if (raw === undefined || raw.trim() === '') {
    return ['zcode'];
  }
  return raw.trim().split(/\s+/);
}

/** Ошибка окружения запуска: не хватает переменной — ошибка с её именем. */
export class SessionEnvironmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionEnvironmentError';
  }
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new SessionEnvironmentError(`переменная окружения ${name} не задана: укажите её в .env workspace и запустите снова`);
  }
  return value.trim();
}

/** Адрес с схемой: строка без схемы дополняется до http://, имя
 *  host.docker.internal заменяется на 127.0.0.1 — так делали пробы. */
export function normalizeBaseUrl(raw: string): string {
  const replaced = raw.replaceAll('host.docker.internal', '127.0.0.1');
  return /^https?:\/\//.test(replaced) ? replaced : `http://${replaced}`;
}

/** Конфигурация модели сеанса из окружения (D12): адрес, токен и модель. */
export function sessionModelConfig(env: NodeJS.ProcessEnv): {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
} {
  const baseUrl = normalizeBaseUrl(requireEnv(env, 'ZAI_BASE_URL'));
  const apiKey = requireEnv(env, 'ZAI_AUTH_TOKEN');
  const modelId = env[WORK_ORDER_MODEL_VARIABLE]?.trim() || requireEnv(env, 'ZAI_MODEL_GLM_5_3');
  return { baseUrl, apiKey, modelId };
}

/** Пишет личный файл провайдеров во временный каталог ОС с правами 0600;
 *  возвращает путь и уборку. Схема файла — как в пробах (набор zai). */
export async function writeProviderFile(env: NodeJS.ProcessEnv, tmpDir?: string): Promise<{
  readonly path: string;
  cleanup(): Promise<void>;
}> {
  const { baseUrl, apiKey, modelId } = sessionModelConfig(env);
  const dir = tmpDir !== undefined ? tmpDir : await mkdtemp(join(tmpdir(), 'forge-work-order-provider-'));
  const path = join(dir, 'provider_config.json');
  const config = {
    schemaVersion: 1,
    config: {
      providerConfigRules: {
        providerRules: [
          {
            providerId: 'forge-work-order',
            providerName: 'forge work-order .env',
            config: {
              group: 'standard-personal',
              access: { type: 'api-key', apiKey },
              api: { type: 'anthropic-messages', baseUrl },
              personalModelIds: [modelId],
            },
          },
        ],
      },
      modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      defaultModelSelection: { providerId: 'forge-work-order', modelId },
    },
  };
  await writeFile(path, JSON.stringify(config), { mode: 0o600 });
  return {
    path,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
