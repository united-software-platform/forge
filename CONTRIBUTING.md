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
| `mise.toml` | задачи и инструменты проекта: `buf`, `node`, `liquibase`, `java`, установка правил, навыков, SDD, вывод данных наката, формирование модели, Сверка 1 |
| `buf.yaml` | конфигурация `buf`: модуль, зависимости, наборы правил |
| `proto/` | модуль носителя Модели данных; `buf.lock` появится вместе с первым proto-файлом |
| `package.json`, `package-lock.json` | зависимости Инструментов forge: рантайм `yaml` и `pg`, проверка типов `typescript` и `@types/node` |
| `tsconfig.json` | проверка типов `tsc --noEmit` для TypeScript без сборки |
| `src/data-model/` | общий код Модели данных: домен MVP-минимума, чтение модели и конфигурации целей |
| `src/target-dictionary/` | прямой словарь типов: тип Атрибута → тип колонки PostgreSQL и тип поля OpenSearch |
| `src/apply-data-output/` | код Инструмента «Вывод данных наката»: `application/`, `infrastructure/` и `cli.ts` |
| `src/db-model-verification/` | код Инструмента «Сверка Модели из базы данных с черновиком»: `domain/`, `application/`, `infrastructure/` и `cli.ts` |
| `src/model-formation/` | код Инструмента формирования модели: `domain/`, `application/`, `infrastructure/` и `cli.ts`; ресурс `infrastructure/scaffold/date.proto` — копия `google/type/date.proto`, приносимая `init` |
| `tests/apply-data-output/` | учебный проект, случаи ошибок, фикстуры, эталоны и тесты |
| `tests/db-model-verification/` | фикстуры каталога PostgreSQL и `_mapping`, тесты сверки и проверка «рабочая» |
| `tests/model-formation/` | тесты плана, сценариев, Сверки 1, записи, init, команды и проверка «рабочая»; временные проекты — в git-ignored `.tmp/` |
| `tests/support/` | общий модуль тестов: накат учебного проекта к службам и уборка |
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

Сверка 1 черновика — одна команда для каталога моделируемого проекта: `buf lint`,
компиляция и правила формата Модели данных тем же кодом, что у вывода данных наката
и Сверки 3; пустой модуль проходит с сообщением:

```bash
mise run model-check
```

Формирование черновика — команды Инструмента (`init`, `add-entity`, `add-attribute`,
`add-enum`, `add-enum-value`, `check`); каталог проекта — первый аргумент после `--`,
по умолчанию текущий. Отказ ничего не записывает: код 1 — причина, код 2 — вызов
или окружение:

```bash
mise run model-form -- <каталог> init shop.orders
mise run model-form -- <каталог> add-entity Customer
mise run model-form -- <каталог> add-attribute Customer birth_date:Date
mise run model-form -- <каталог> check
```

Проверка Инструмента формирования — типы (`tsc --noEmit`), юнит-тесты
и доказательство «рабочая»: модель учебного проекта строится командами,
выведенные данные наката совпадают с эталоном байт в байт, повторное построение
воспроизводится, построенная модель накатывается в пустые службы и проходит
Сверку 3 по обеим целям, созданное убирается:

```bash
mise run model-form-check
```
`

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

Проверка Инструмента сверки «Сверка Модели из базы данных с черновиком» — типы
(`tsc --noEmit`), юнит-тесты на фикстурах каталога PostgreSQL и `_mapping`
и доказательство «рабочая»: учебная модель накатывается в пустые службы,
сверка обеих целей даёт код 0, внесённый дрейф — код 1 с отчётом ровно
о внесённом, затем созданное убирается:

```bash
mise run model-db-verify-check
```

Сверка для моделируемого проекта — один запуск, одна цель (`postgresql`
или `opensearch`); несекретные координаты — аргументами, секреты — переменными
окружения:

```bash
mise run model-db-verify -- tests/apply-data-output/project --target postgresql --database check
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
| 1.2.0 | 2026-12-04 | FRGT-008 | ZCode | GLM-5.3 | Устройство репозитория дополнено модулями `src/data-model/`, `src/target-dictionary/`, `src/db-model-verification/`, `tests/db-model-verification/` и `tests/support/`; строка `package.json` переписана под зависимости обоих Инструментов (`pg` — рантайм); в «Проверках» — команды `model-db-verify-check` и `model-db-verify` с порядком аргументов |
| 1.3.0 | 2026-12-04 | FRGT-009 | ZCode | GLM-5.3 | Устройство репозитория дополнено модулями `src/model-formation/` (с ресурсом `infrastructure/scaffold/date.proto`) и `tests/model-formation/`, упомянут git-ignored `.tmp/`; в «Проверках» — Сверка 1 командой `model-check` (прежний фрагмент `buf lint && buf build` заменён), команды формирования `model-form` и проверка `model-form-check` |
