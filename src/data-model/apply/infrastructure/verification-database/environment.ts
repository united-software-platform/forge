// Чтение окружения служб Проверочной базы данных: порты — PG_PORT
// и OPENSEARCH_PORT с умолчаниями 5432 и 9200, секреты — POSTGRES_PASSWORD
// и OPENSEARCH_ADMIN_PASSWORD; незаданный секрет — ошибка окружения
// с именем переменной (ENV-005).

import { EnvironmentError } from '../../../shared/index.ts';

/** Координаты и секреты служб Проверочной базы данных. */
export interface ServiceEnvironment {
  readonly pgPort: number;
  readonly osPort: number;
  readonly postgresPassword: string;
  readonly opensearchAdminPassword: string;
}

/** Читает окружение процесса команды; незаданный секрет — ошибка окружения. */
export function readServiceEnvironment(env: NodeJS.ProcessEnv): ServiceEnvironment {
  return {
    pgPort: Number(env.PG_PORT ?? 5432),
    osPort: Number(env.OPENSEARCH_PORT ?? 9200),
    postgresPassword: requireSecret(env, 'POSTGRES_PASSWORD'),
    opensearchAdminPassword: requireSecret(env, 'OPENSEARCH_ADMIN_PASSWORD'),
  };
}

function requireSecret(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new EnvironmentError(`Секретная переменная ${name} не задана: подключите .env workspace (ENV-005)`);
  }
  return value;
}
