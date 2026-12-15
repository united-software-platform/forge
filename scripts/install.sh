#!/usr/bin/env bash
# Установка Рабочего процесса изменения модели forge в проект-потребитель.
#
# Запуск в корне проекта одной командой:
#   curl -fsSL https://raw.githubusercontent.com/united-software-platform/forge/main/scripts/install.sh | bash
# Необязательный аргумент — каталог проекта, по умолчанию текущий.
#
# По порядку: зависимости (mise install), окружение с S3 (mise run env-up),
# файлы процесса (.zcode/workflows/), переменные (.env) и проверка готовности.
# Повторный запуск — обновление: файлы процесса заменяются, вопросы не задаются.
#
# Источник файлов — raw.githubusercontent.com по версии FORGE_REF (умолчание main);
# FORGE_RAW заменяет источник целиком: зеркало, закрытый репозиторий, file://.
# Значения переменных скрипт не подставляет — доступ к серверу Инструментов и S3
# выдаёт администратор.
#
# Коды возврата: 0 — установлено и готово; 3 — установлено, но не готово,
# неготовное перечислено в stderr; 1 — установить не удалось, причина в stderr.

REF="${FORGE_REF:-main}"
RAW="${FORGE_RAW:-https://raw.githubusercontent.com/united-software-platform/forge/$REF}"
WORKFLOWS_RELATIVE=".zcode/workflows"
PROCESS_FILES=(model-change-v2.dwf.ts forge-bridge.mjs)
ACCESS_VARIABLES=(FORGE_MCP_HTTP_TOKEN FORGE_S3_ACCESS_KEY FORGE_S3_SECRET_KEY)

say() { printf '%s\n' "$*"; }
die() { printf 'не удалось установить: %s\n' "$*" >&2; exit 1; }

# Временный каталог скачивания — глобальный: ловушка EXIT живёт дольше main.
tmp=""
cleanup() {
  [ -n "${tmp:-}" ] && rm -rf "$tmp" || true
}

# Значение переменной в .env проекта непустое — с учётом кавычек.
filled_in_file() {
  local line
  line="$(grep -E "^${1}=" "$PROJECT/.env" 2>/dev/null | tail -n 1)" || return 1
  line="${line#*=}"
  line="${line#\"}"
  line="${line%\"}"
  line="${line#\'}"
  line="${line%\'}"
  [ -n "$line" ]
}

# Проверка готовности проекта к запуску процесса. Выполняется под mise exec —
# переменные проекта видны так, как их увидит процесс; PROJECT и WORKFLOWS
# передаются окружением. Возвращает 0 или 3.
readiness() {
  local name unfilled='' invisible='' endpoint bucket code
  local variables=(FORGE_MCP_HTTP_TOKEN FORGE_S3_ACCESS_KEY FORGE_S3_SECRET_KEY)

  for name in "${variables[@]}"; do
    [ -n "${!name:-}" ] && continue
    if filled_in_file "$name"; then invisible="$invisible $name"; else unfilled="$unfilled $name"; fi
  done
  if [ -n "$unfilled" ]; then
    printf 'не заполнены переменные:%s — заполните %s/.env и запустите снова\n' "$unfilled" "$PROJECT" >&2
  fi
  if [ -n "$invisible" ]; then
    printf 'переменные заполнены, но не видны процессу:%s — подключите .env к окружению: _.file = ".env" в mise.toml проекта\n' "$invisible" >&2
  fi
  [ -z "$unfilled$invisible" ] || return 3

  # Сервер Инструментов и службы — существующей командой файла процесса.
  node "$WORKFLOWS/forge-bridge.mjs" call verification_database_ping \
    '{"database":"forge_verification","index_prefix":"forge_verification_","insecure_tls":true}' || {
    printf 'сервер Инструментов forge не отвечает, токен не подошёл или службы недоступны — поднимите окружение (mise run env-up) и сервер в forge (mise daemons start tools-serve)\n' >&2
    return 3
  }

  # Доступ к бакету S3 — подписанный запрос HEAD ключами проекта.
  endpoint="${FORGE_S3_ENDPOINT:-http://127.0.0.1:${MINIO_PORT:-9000}}"
  endpoint="${endpoint%/}"
  bucket="${FORGE_S3_BUCKET:-forge}"
  code="$(curl --silent --output /dev/null --write-out '%{http_code}' --head \
    --aws-sigv4 "aws:amz:${FORGE_S3_REGION:-us-east-1}:s3" \
    --user "$FORGE_S3_ACCESS_KEY:$FORGE_S3_SECRET_KEY" "$endpoint/$bucket/")" || code=000
  case "$code" in
    200) return 0 ;;
    403)
      printf 'S3 отказал в доступе (%s) — проверьте ключи FORGE_S3_ACCESS_KEY и FORGE_S3_SECRET_KEY: доступ выдаёт администратор; если ключи верны, а бакета %s нет — создайте его в forge: mise run model-versioning-setup\n' "$endpoint" "$bucket" >&2
      ;;
    404)
      printf 'бакета %s нет в S3 (%s) — создайте его в forge: mise run model-versioning-setup\n' "$bucket" "$endpoint" >&2
      ;;
    000)
      printf 'S3 недоступен: %s — поднимите окружение: mise run env-up\n' "$endpoint" >&2
      ;;
    *)
      printf 'S3 ответил %s на запрос к бакету %s (%s)\n' "$code" "$bucket" "$endpoint" >&2
      ;;
  esac
  return 3
}

main() {
  local project="${1:-.}" file name status
  for tool in curl mise; do
    command -v "$tool" >/dev/null 2>&1 || die "нужен $tool"
  done
  curl --help all 2>/dev/null | grep -q -- '--aws-sigv4' || die 'нужен curl с поддержкой --aws-sigv4 (от версии 7.75)'
  PROJECT="$(cd "$project" && pwd -P)" || die "каталог проекта не существует: $project"
  [ ! -e "$PROJECT/scripts/install.sh" ] || die "$PROJECT — это forge: процесс здесь уже оригинальный, скрипт ставит его в другой проект"
  WORKFLOWS="$PROJECT/$WORKFLOWS_RELATIVE"
  say "Проект: $PROJECT"

  say 'Шаг 1 из 5 — зависимости: mise install'
  mise -C "$PROJECT" install || die 'mise install не выполнилась'
  mise -C "$PROJECT" exec -- node --version >/dev/null 2>&1 || die 'в проекте не разрешается node — закрепите его в mise.toml проекта (mise use node@<версия>)'

  say 'Шаг 2 из 5 — окружение с S3: mise run env-up'
  mise -C "$PROJECT" run env-up || die 'задача env-up недоступна или службы не поднялись: проект должен лежать в workspace, где объявлен общий набор служб'

  say "Шаг 3 из 5 — Рабочий процесс: $WORKFLOWS_RELATIVE (источник: $RAW)"
  # Оба файла скачиваются во временный каталог и встают на место парой:
  # неудача не оставляет наполовину обновлённой пары.
  tmp="$(mktemp -d)"
  trap cleanup EXIT
  for file in "${PROCESS_FILES[@]}"; do
    curl -fsSL -o "$tmp/$file" "$RAW/$WORKFLOWS_RELATIVE/$file" || die "не скачался $file из $RAW/$WORKFLOWS_RELATIVE/"
  done
  mkdir -p "$WORKFLOWS"
  for file in "${PROCESS_FILES[@]}"; do
    mv "$tmp/$file" "$WORKFLOWS/$file"
  done

  say "Шаг 4 из 5 — переменные доступа: $PROJECT/.env"
  if [ ! -e "$PROJECT/.env" ]; then
    (umask 077
     : > "$PROJECT/.env")
  fi
  if [ -s "$PROJECT/.env" ] && [ "$(tail -c 1 "$PROJECT/.env" | wc -l)" -eq 0 ]; then
    printf '\n' >> "$PROJECT/.env"
  fi
  for name in "${ACCESS_VARIABLES[@]}"; do
    grep -q "^${name}=" "$PROJECT/.env" || printf '%s=\n' "$name" >> "$PROJECT/.env"
  done
  if git -C "$PROJECT" rev-parse --is-inside-work-tree >/dev/null 2>&1 && ! git -C "$PROJECT" check-ignore -q .env; then
    say 'внимание: .env не игнорируется git — добавьте .env в .gitignore проекта'
  fi

  say 'Шаг 5 из 5 — проверка готовности'
  status=0
  # Функции проверки передаются текстом, пути — окружением: переменные
  # оболочки в дочерний bash не попадают.
  mise -C "$PROJECT" exec -- env PROJECT="$PROJECT" WORKFLOWS="$WORKFLOWS" \
    bash -c "$(declare -f filled_in_file readiness); readiness" || status=$?
  [ "$status" -eq 0 ] || [ "$status" -eq 3 ] || die "проверка готовности не выполнилась (код $status)"
  [ "$status" -eq 0 ] || exit 3
  say 'Готово: Рабочий процесс установлен, окружение доступно.'
  say "Откройте $PROJECT в ZCode и запустите /workflow model-change-v2 — задайте Намерение и имя модели."
}

# Запущен файлом или из канала (curl | bash) — устанавливает; прочитан командой
# source — только описывает функции.
if [ -z "${BASH_SOURCE[0]:-}" ] || [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  main "$@"
fi
