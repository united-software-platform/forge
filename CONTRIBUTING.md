# CONTRIBUTING

**Предмет:** разработка продукта — уровень работы над предметом: как этот предмет создаётся, правила и процесс.

Как править forge: настроить окружение под свой харнес, вести ветки и коммиты по правилам проекта.

---

## Навигация

- [Устройство репозитория](#устройство-репозитория)
- [Окружение и харнесы](#окружение-и-харнесы)
- [Проверки](#проверки)
- [Правила и процесс](#правила-и-процесс)

---

## Устройство репозитория

| Путь | Назначение |
|------|------------|
| `mise.toml` | задачи и инструменты проекта: `buf`, `node`, `liquibase`, `java`, установка правил, навыков, SDD, вывод данных наката |
| `buf.yaml` | конфигурация `buf`: модуль, зависимости, наборы правил |
| `proto/` | модуль носителя Модели данных; `buf.lock` появится вместе с первым proto-файлом |
| `package.json`, `package-lock.json` | зависимости Инструмента «Вывод данных наката»: рантайм `yaml`, проверка типов `typescript` и `@types/node`, тестовый клиент `pg` |
| `tsconfig.json` | проверка типов `tsc --noEmit` для TypeScript без сборки |
| `src/apply-data-output/` | код Инструмента: `domain/`, `application/`, `infrastructure/` и `cli.ts` |
| `tests/apply-data-output/` | учебный проект, случаи ошибок, фикстуры, эталоны и тесты |
| `liquibase.json` | манифест пакетов Liquibase для PostgreSQL (LPM) |
| `liquibase_libs/`, `node_modules/` | ставятся задачей `model-apply-data-setup`, git-ignored |
| `scripts/` | скрипты установки (mattpocock/skills) |
| `openspec/` | процесс SDD: спеки и изменения |
| `AGENTS.md` | точка входа агентов: перечень подключённых правил |
| `.tessera/rules/` | копии правил tessera — ставятся задачей `init-tessera-rules` |
| `.agents/`, `.claude/`, `.zcode/` | каталоги навыков харнесов — симлинки в машинное хранилище, git-ignored |

---

## Окружение и харнесы

Харнес не закрепляется: forge работает с любым харнесом, читающим каталог навыков формата
Agent Skills. Перечень задач печатает `mise tasks`. Настройка с нуля:

```bash
mise run init-tessera-rules            # правила tessera: копии в .tessera/rules/ + секция AGENTS.md
mise run openspec-init --tools zcode   # структура SDD и навыки workflow; --tools <харнес|all|none>
mise run init-mattpocock-skills        # навыки mattpocock/skills симлинками
```

Каталоги назначения: `.agents/skills` — стандартный, читаемый ZCode, Codex, Gemini CLI
и OpenCode; `.claude/skills` — при наличии `.claude`. Харнес вне стандарта получает свой
каталог параметром:

```bash
mise run init-mattpocock-skills --skills-dir .my-harness/skills
```

Обновление поставок — повторный запуск тех же задач, снятие навыков — `--uninstall`.

---

## Проверки

Проверка носителя Модели данных — `buf lint` и `buf build` на модуле `proto/`; пустой модуль проходит с сообщением:

```bash
mise run model-check
```

Подготовка окружения Инструмента «Вывод данных наката» — зависимости npm и пакеты Liquibase
PostgreSQL по манифесту `liquibase.json`. При первом вызове `liquibase lpm` Liquibase сам
скачивает менеджер LPM в свой каталог установки; пакеты ставятся в `liquibase_libs/`
корня forge. Для Liquibase нужна Java — закреплена в `mise.toml`, ставится `mise install`:

```bash
mise run model-apply-data-setup
```

Проверка Инструмента — типы (`tsc --noEmit`), юнит-тесты (`node --test`) и доказательство
«рабочая»: выведенные данные наката учебного проекта применяются к пустым PostgreSQL
и OpenSearch — службам окружения, — прогон убирает за собой созданное и сверяет повторный
вывод побайтно. Службы поднимаются задачей `env-up` зонтика; при недоступной службе
проверка падает с её именем:

```bash
mise run env-up
mise run model-apply-data-check
```

Вывод данных наката для моделируемого проекта — каталог проекта аргументом после `--`
(по умолчанию текущий):

```bash
mise run model-apply-data -- tests/apply-data-output/project
```

---

## Правила и процесс

Полный перечень подключённых правил — в [AGENTS.md](./AGENTS.md); копии —
в [`.tessera/rules/`](./.tessera/rules/).

**Ветки и именование фичей.** Базовая ветка — `main`; имена `main`, `master`, `develop`
заняты защищёнными ветками [GIT-006](./.tessera/rules/git-rules.md#рабочая-ветка). Одна
ветка — одна законченная задача [GIT-005](./.tessera/rules/git-rules.md#рабочая-ветка).
Шаблон имени рабочей ветки проекта:

```text
feature/<код>-<номер>-<slug>   новая возможность     feature/FRGT-002-order-schema
fix/<код>-<номер>-<slug>       исправление           fix/FRGT-003-index-alias
```

Код и номер задачи — из трекера проекта; код фиксируется один раз для репозитория.

**Коммиты.** Заголовок `FRGT-NNN: описание задачи`, пустая строка, тело с перечнем
выполненной работы — [GIT-009](./.tessera/rules/git-rules.md#формат-сообщения-коммита).
Код, номер и описание уточняются до коммита, если не названы явно
[GIT-010](./.tessera/rules/git-rules.md#формат-сообщения-коммита). Служебные подписи
агентов запрещены [GIT-012](./.tessera/rules/git-rules.md#запрет-служебных-подписей);
коммит и push — по явному запросу
[GIT-015](./.tessera/rules/git-rules.md#коммиты-и-push).

**Смежные нормы** — кодами правил: чтение документов
[READ-001](./.tessera/rules/reading-rules.md#гейт-чтения-read-001003), оформление
[DOC-001](./.tessera/rules/documentation-rules.md#язык-и-терминология), архитектура
[CLAR-001](./.tessera/rules/clean-architecture.md#слои-и-направление-зависимостей-clar-001),
домен [DDD-001](./.tessera/rules/ddd.md#единый-язык-ddd-001002), разделение чтения
и записи [CQRS-001](./.tessera/rules/cqrs.md#принцип).

---

## Версионирование

| Версия | Дата | Задача | Агент | Модель | Описание изменений |
|--------|------|--------|-------|--------|--------------------|
| 1.0.0 | 2026-12-02 | Запрос пользователя: создать краткий CONTRIBUTING | ZCode | GLM-5.3-Flash | Начальное создание: устройство репозитория, настройка окружения под харнес (mise-задачи, каталоги навыков, --skills-dir), проверки, правила и процесс — шаблон имён веток feature/fix, формат коммитов и ссылки кодами правил |
| 1.0.1 | 2026-12-03 | FRGT-004 | ZCode | GLM-5.3 | Устройство репозитория: `mise.toml` описан как задачи и инструменты проекта, добавлены строки `buf.yaml` и `proto/`; раздел «Проверки» — команда `mise run model-check` вместо абзаца об отсутствии автоматических проверок |
| 1.1.0 | 2026-12-03 | FRGT-007 | ZCode | GLM-5.3 | Устройство репозитория дополнено кодом Инструмента «Вывод данных наката»: `package.json`, `tsconfig.json`, `src/apply-data-output/`, `tests/apply-data-output/`, `liquibase.json`, git-ignored `liquibase_libs/` и `node_modules/`; в «Проверках» — команды `model-apply-data-setup`, `env-up` + `model-apply-data-check`, `model-apply-data`; отмечено поведение LPM при первом вызове и предусловие Java |
