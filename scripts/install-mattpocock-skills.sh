#!/usr/bin/env bash
# Установка навыков mattpocock/skills (https://github.com/mattpocock/skills)
# в каталоги навыков текущего проекта — область project.
#
# Репозиторий-источник — плагин Claude Code и других харнесов не знает, поэтому
# навыки связываются симлинками в стандартные каталоги Agent Skills:
#   .agents/skills — каталог проекта, читаемый ZCode, Codex, Gemini CLI, OpenCode;
#   .claude/skills — каталог проекта Claude Code, подключается при наличии .claude;
#   свой каталог   — параметром --skills-dir <путь> (повторяемым).
# Хардкода под конкретный харнес нет: какой каталог читать, решает сам харнес.
#
# Источники лежат в клоне ~/.local/share/mattpocock-skills: в проект идут только
# симлинки, клон на машине. Обновление — повторный запуск, удаление — --uninstall.

set -euo pipefail

REPO_URL="https://github.com/mattpocock/skills.git"
STORAGE="${MATTSKILLS_STORAGE:-$HOME/.local/share/mattpocock-skills}"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SKILLS_SRC="$STORAGE/skills"
UNINSTALL=0
EXTRA_DIRS=()

usage() {
  cat <<'USAGE'
Использование: scripts/install-mattpocock-skills.sh [параметры]

Параметры:
  --skills-dir <путь>  дополнительный каталог навыков (повторяемый);
                       относительный путь считается от корня проекта
  --uninstall          снять симлинки, поставленные скриптом, и удалить клон
  -h, --help           справка

Каталоги назначения по умолчанию: .agents/skills — всегда, .claude/skills —
при наличии .claude в проекте. Навыки — все каталоги skills/*/*/ c SKILL.md.
USAGE
}

die() { echo "ошибка: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --skills-dir)
      [ -n "${2:-}" ] || die "параметру --skills-dir нужно значение"
      EXTRA_DIRS+=("$2"); shift 2 ;;
    --skills-dir=*)
      EXTRA_DIRS+=("${1#--skills-dir=}"); shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "неизвестный аргумент: $1" ;;
  esac
done

# Каталоги назначения: стандартные каталоги Agent Skills проекта плюс --skills-dir.
TARGETS=("$PROJECT_DIR/.agents/skills")
if [ -d "$PROJECT_DIR/.claude" ]; then
  TARGETS+=("$PROJECT_DIR/.claude/skills")
fi
for dir in "${EXTRA_DIRS[@]+"${EXTRA_DIRS[@]}"}"; do
  case "$dir" in /*) ;; *) dir="$PROJECT_DIR/$dir" ;; esac
  TARGETS+=("$dir")
done

link_is_ours() { # путь симлинка: цель лежит в хранилище
  local target
  [ -L "$1" ] || return 1
  target="$(readlink "$1")"
  [ "$target" = "$STORAGE" ] || [ "${target#"$STORAGE"/}" != "$target" ]
}

if [ "$UNINSTALL" -eq 1 ]; then
  removed=0
  for target in "${TARGETS[@]}"; do
    [ -d "$target" ] || continue
    for link in "$target"/*; do
      if link_is_ours "$link"; then
        rm "$link"
        removed=$((removed + 1))
      fi
    done
  done
  if [ -d "$STORAGE" ]; then
    rm -rf "$STORAGE"
    echo "Клон удалён: $STORAGE"
  fi
  echo "Снято симлинков: $removed"
  exit 0
fi

# Источник: клон или обновление ветки main.
if [ -d "$STORAGE/.git" ]; then
  echo "Обновляю клон $STORAGE..."
  git -C "$STORAGE" fetch --quiet origin
  git -C "$STORAGE" reset --quiet --hard origin/main
else
  echo "Клонирую $REPO_URL в $STORAGE..."
  rm -rf "$STORAGE"
  git clone --quiet "$REPO_URL" "$STORAGE"
fi
[ -d "$SKILLS_SRC" ] || die "в репозитории нет каталога skills/ — структура источника изменилась"

# Навыки: каждый каталог skills/<каталог>/<имя> c SKILL.md.
SKILL_PATHS=()
for catalog in "$SKILLS_SRC"/*/; do
  for skill in "$catalog"*/; do
    [ -f "$skill/SKILL.md" ] && SKILL_PATHS+=("${skill%/}")
  done
done
[ "${#SKILL_PATHS[@]}" -gt 0 ] || die "в источнике не найдено ни одного навыка (skills/*/*/SKILL.md)"

created=0
recreated=0
skipped=0
broken=0
for target in "${TARGETS[@]}"; do
  mkdir -p "$target"
  for skill in "${SKILL_PATHS[@]}"; do
    name="$(basename "$skill")"
    link="$target/$name"
    if [ -e "$link" ] && [ ! -L "$link" ]; then
      echo "  пропущено, не симлинк скрипта: $link"
      skipped=$((skipped + 1))
      continue
    fi
    if [ -L "$link" ]; then
      recreated=$((recreated + 1))
    else
      created=$((created + 1))
    fi
    ln -sfn "$skill" "$link"
    [ -f "$link/SKILL.md" ] || { echo "  неисправная ссылка: $link"; broken=$((broken + 1)); }
  done
  echo "  $target — проверка пройдена"
done

echo
echo "Отчёт об установке"
echo "  Навыков в источнике: ${#SKILL_PATHS[@]}."
echo "  Ссылки: создано $created, пересоздано $recreated, пропущено $skipped, неисправных $broken."
echo "  Хранилище: $STORAGE."
echo "Готово. Перезапустите сессию харнеса, чтобы он увидел навыки."
[ "$broken" -eq 0 ] || exit 1
