// Шаблоны комплекта: инструкция README.md и сценарий наката apply.sh.
// Команды наката и параметры потребителя живут здесь же одним словарём —
// манифест и сценарий говорят одно и то же. Секретов шаблоны не содержат:
// учётные данные приходят переменными окружения при накате.

import type { KitApplyCommand, KitConsumerParameter } from '../../application/contracts.ts';

/** Команды наката по целям — те же действия выполняет apply.sh. */
export const KIT_APPLY_COMMANDS: readonly KitApplyCommand[] = [
  {
    target: 'postgresql',
    command:
      'liquibase update --changelog-file=changelogs/root-changelog.xml --url=jdbc:postgresql://$KIT_PG_HOST:$KIT_PG_PORT/$KIT_PG_DATABASE --username=$KIT_PG_USER',
  },
  {
    target: 'opensearch',
    command:
      'PUT $KIT_OPENSEARCH_URL/$KIT_OPENSEARCH_PREFIX<имя файла opensearch/*.json без .json> с телом файла',
  },
];

/** Параметры потребителя: задаются окружением, сценарий наката читает их. */
export const KIT_CONSUMER_PARAMETERS: readonly KitConsumerParameter[] = [
  { name: 'KIT_PG_HOST', description: 'хост PostgreSQL', required: true },
  { name: 'KIT_PG_PORT', description: 'порт PostgreSQL', required: true },
  { name: 'KIT_PG_DATABASE', description: 'база PostgreSQL (пустая)', required: true },
  { name: 'KIT_PG_USER', description: 'пользователь PostgreSQL', required: true },
  {
    name: 'LIQUIBASE_COMMAND_PASSWORD',
    description: 'пароль PostgreSQL для Liquibase',
    required: true,
  },
  { name: 'KIT_OPENSEARCH_URL', description: 'адрес OpenSearch с схемой', required: true },
  {
    name: 'KIT_OPENSEARCH_PREFIX',
    description: 'префикс имён индексов, по умолчанию без префикса',
    required: false,
  },
  { name: 'KIT_OPENSEARCH_USER', description: 'пользователь OpenSearch', required: true },
  { name: 'KIT_OPENSEARCH_PASSWORD', description: 'пароль OpenSearch', required: true },
  {
    name: 'KIT_OPENSEARCH_INSECURE_TLS',
    description: 'true — не проверять сертификат OpenSearch, по умолчанию проверяется',
    required: false,
  },
];

/** Инструкция комплекта: происхождение, состав, накат и коды возврата. */
export function renderKitReadme(origin: string): string {
  return `# Комплект Данных наката

Происхождение: ${origin}

## Состав

- \`changelogs/\` — корневой changelog Liquibase и файлы changeset по видам объектов.
- \`opensearch/\` — Index JSON поисковой цели.
- \`liquibase_libs/\` — пакеты драйвера PostgreSQL, которыми шёл Накат в forge.
- \`apply.sh\` — сценарий наката; \`manifest.json\` — перечень файлов с контрольными суммами.

## Что нужно

Liquibase, Java и curl в PATH; пустые база PostgreSQL и инстанс OpenSearch.

## Накат

Задайте параметры окружения и запустите сценарий из каталога комплекта:

${KIT_CONSUMER_PARAMETERS.map((p) => `- \`${p.name}\` — ${p.description}${p.required ? '' : ' (необязательный)'}.`).join('\n')}

\`\`\`bash
LIQUIBASE_COMMAND_PASSWORD=… KIT_PG_HOST=… KIT_PG_PORT=5432 KIT_PG_DATABASE=… KIT_PG_USER=… \\
KIT_OPENSEARCH_URL=https://… KIT_OPENSEARCH_USER=… KIT_OPENSEARCH_PASSWORD=… ./apply.sh
\`\`\`

Пароль передаётся переменной окружения, не аргументом. Накат рассчитан
на пустые цели: существующие объекты и индексы — ошибка.

## Коды возврата apply.sh

- 0 — накат выполнен;
- 1 — цель отказала: накат или создание индекса не удалось;
- 2 — сценарий вызван неверно: переданы аргументы или не заданы переменные.

## Проверка

Контрольные суммы файлов — в \`manifest.json\`:

\`\`\`bash
sha256sum changelogs/root-changelog.xml
\`\`\`
`;
}

/** Сценарий наката: тот же вызов, что делает Накат в Проверочной базе
 *  данных; параметры потребителя — из окружения, аргументов нет. */
export function renderApplyScript(): string {
  return `#!/usr/bin/env bash
# Накат комплекта Данных наката: реляционная цель — Liquibase update,
# поисковая — PUT каждого Index JSON. Параметры — переменными окружения:
${KIT_CONSUMER_PARAMETERS.map((p) => `#   ${p.name} — ${p.description}.`).join('\n')}
set -euo pipefail
cd "$(dirname "$0")"

if [ "$#" -ne 0 ]; then
  echo "Аргументы не принимаются: параметры задаются переменными окружения." >&2
  echo "Пароль передаётся переменной окружения LIQUIBASE_COMMAND_PASSWORD, не аргументом." >&2
  echo "Переменные: ${KIT_CONSUMER_PARAMETERS.map((p) => p.name).join(', ')}" >&2
  exit 2
fi

missing=()
for name in ${KIT_CONSUMER_PARAMETERS.filter((p) => p.required).map((p) => p.name).join(' ')}; do
  if [ -z "\${!name:-}" ]; then
    missing+=("$name")
  fi
done
if [ "\${#missing[@]}" -ne 0 ]; then
  echo "Не заданы переменные окружения: \${missing[*]}." >&2
  echo "Пароль передаётся переменной окружения, не аргументом." >&2
  exit 2
fi

insecure=""
if [ "$KIT_OPENSEARCH_INSECURE_TLS" = "true" ]; then
  insecure="insecure"
fi

liquibase update \\
  --changelog-file=changelogs/root-changelog.xml \\
  --url="jdbc:postgresql://$KIT_PG_HOST:$KIT_PG_PORT/$KIT_PG_DATABASE" \\
  --username="$KIT_PG_USER"

index_count=0
for index_json in opensearch/*.json; do
  index_name="$(basename "$index_json" .json)"
  printf 'user = "%s:%s"\\n%s\\n' \\
    "$(printf '%s' "$KIT_OPENSEARCH_USER" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')" \\
    "$(printf '%s' "$KIT_OPENSEARCH_PASSWORD" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')" \\
    "$insecure" \\
    | curl --silent --show-error --fail --config - \\
        --request PUT --header 'Content-Type: application/json' \\
        --data-binary @"$index_json" \\
        "$KIT_OPENSEARCH_URL/$KIT_OPENSEARCH_PREFIX$index_name"
  index_count=$((index_count + 1))
done

echo "Накат выполнен: база — Liquibase update, индексов — $index_count."
`;
}
