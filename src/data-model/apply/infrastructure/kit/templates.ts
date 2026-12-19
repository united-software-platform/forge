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
      'HEAD $KIT_OPENSEARCH_URL/$KIT_OPENSEARCH_PREFIX<имя файла opensearch/*.json без .json> — код 200: индекс существует и пропускается; код 404: PUT с телом файла; PUT /<индекс>/_mapping с телом файла opensearch-mapping/*.json — дополнение mapping',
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

/** Инструкция комплекта: состав, накат и коды возврата. Происхождение
 *  инструкция не называет — упаковка одна на все комплекты, происхождение
 *  называет манифест комплекта. */
export function renderKitReadme(): string {
  return `# Комплект Данных наката

## Состав

- \`changelogs/\` — корневой changelog Liquibase и файлы changeset по видам объектов.
- \`opensearch/\` — Index JSON поисковой цели.
- \`opensearch-mapping/\` — дополнения mapping существующих индексов.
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

Пароль передаётся переменной окружения, не аргументом.

Повторный запуск безопасен: применённые changeset Liquibase пропускаются,
существующие индексы не пересоздаются, недостающие создаются, дополнения
mapping применяются повторно тем же определением.

## Коды возврата apply.sh

- 0 — цели применены или уже находятся в состоянии комплекта;
- 1 — цель отказала: Liquibase или OpenSearch;
- 2 — сценарий вызван неверно: переданы аргументы или не заданы обязательные переменные.

## Переход между версиями

Комплект накатывается на пустые цели и на цели предыдущей Версии модели:
changeset прежней Версии модели пропускаются как выполненные, применяются
только дополнения, существующие индексы не пересоздаются и получают новые
поля. С Версии модели более ранней, чем предыдущая, — переход с чистых
целей: чистая база PostgreSQL и пустой инстанс OpenSearch.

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
# поисковая — HEAD каждого индекса, PUT только отсутствующего и дополнение
# mapping каждого файла opensearch-mapping/. Параметры — переменными окружения:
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
if [ "\${KIT_OPENSEARCH_INSECURE_TLS:-}" = "true" ]; then
  insecure="insecure"
fi

# Отказ цели: причина уже выведена инструментом — Liquibase или curl;
# здесь — пояснение о границах наката и код 1 из README.md комплекта.
target_failed() {
  echo "Цель отказала — накат прерван, причина — в выводе выше." >&2
  echo "Комплект накатывается на пустые цели и на цели предыдущей Версии модели; с более ранней — с чистых целей." >&2
  echo "Повторный запуск этого же комплекта безопасен; при целях более ранней Версии модели начните с чистой базы и пустого OpenSearch: см. README.md, раздел «Переход между версиями»." >&2
  exit 1
}

if ! liquibase update \\
  --changelog-file=changelogs/root-changelog.xml \\
  --url="jdbc:postgresql://$KIT_PG_HOST:$KIT_PG_PORT/$KIT_PG_DATABASE" \\
  --username="$KIT_PG_USER"; then
  target_failed
fi

# Вызов curl к поисковой цели: одни учётные данные и флаг доверия сертификата —
# и для проверки существования индекса, и для его создания, и для дополнения mapping.
os_curl() {
  printf 'user = "%s:%s"\\n%s\\n' \\
    "$(printf '%s' "$KIT_OPENSEARCH_USER" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')" \\
    "$(printf '%s' "$KIT_OPENSEARCH_PASSWORD" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')" \\
    "$insecure" \\
    | curl --silent --show-error --config - "$@"
}

created=0
skipped=0
for index_json in opensearch/*.json; do
  index_name="$(basename "$index_json" .json)"
  index_url="$KIT_OPENSEARCH_URL/\${KIT_OPENSEARCH_PREFIX:-}$index_name"
  head_status="$(os_curl --head --output /dev/null --write-out '%{http_code}' "$index_url")" || {
    echo "Не удалось проверить индекс $index_name." >&2
    target_failed
  }
  case "$head_status" in
    200)
      echo "Индекс $index_name уже существует — пропущен."
      skipped=$((skipped + 1))
      ;;
    404)
      if ! os_curl --request PUT --fail --header 'Content-Type: application/json' \\
        --data-binary @"$index_json" "$index_url"; then
        echo "Не удалось создать индекс $index_name." >&2
        target_failed
      fi
      created=$((created + 1))
      ;;
    *)
      echo "OpenSearch ответил кодом $head_status на проверку индекса $index_name." >&2
      target_failed
      ;;
  esac
done

# Дополнения mapping — после индексов: запрос идемпотентен, на пустых целях
# и на целях любой Версии модели сценарий один и тот же.
mapping_applied=0
for mapping_json in opensearch-mapping/*.json; do
  [ -e "$mapping_json" ] || continue
  mapping_name="$(basename "$mapping_json" .json)"
  mapping_url="$KIT_OPENSEARCH_URL/\${KIT_OPENSEARCH_PREFIX:-}$mapping_name/_mapping"
  if ! os_curl --request PUT --fail --header 'Content-Type: application/json' \\
    --data-binary @"$mapping_json" "$mapping_url"; then
    echo "Не удалось дополнить mapping индекса $mapping_name." >&2
    target_failed
  fi
  mapping_applied=$((mapping_applied + 1))
done

echo "Накат выполнен: база — Liquibase update, индексов создано — $created, пропущено — $skipped, mapping дополнено — $mapping_applied."
`;
}
