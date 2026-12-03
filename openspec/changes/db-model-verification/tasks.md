# Tasks

Задачи изменения `db-model-verification`: реализация Инструмента сверки по [спеке](./specs/db-model-verification/spec.md) и [дизайну](./design.md); в каждой задаче назван способ её проверки.

---

## Навигация

- [1. Общий код: модули data-model и target-dictionary](#1-общий-код-модули-data-model-и-target-dictionary)
- [2. Домен сверки: образ цели и правило](#2-домен-сверки-образ-цели-и-правило)
- [3. Приложение: сценарий и порты](#3-приложение-сценарий-и-порты)
- [4. Инфраструктура: читатели, образ черновика, отчёт, команда](#4-инфраструктура-читатели-образ-черновика-отчёт-команда)
- [5. Зависимости и задачи mise](#5-зависимости-и-задачи-mise)
- [6. Доказательство «рабочая» и документация](#6-доказательство-рабочая-и-документация)
- [Workflow follow-up](#workflow-follow-up)
- [Версионирование](#версионирование)

---

## 1. Общий код: модули data-model и target-dictionary

Рефакторинг без изменения поведения (D1); служб не требует.

- [x] 1.1 Завести `src/data-model/` и перенести из `src/apply-data-output/` Домен (`domain/model.ts`, `source.ts`, `rules.ts`, `naming.ts`, `violation.ts`), контракты чтения Приложения (`ModelReader`, `ModelReadResult`, `ConfigReader`, `ConfigReadResult`, `TargetConfiguration`), `errors.ts` с `EnvironmentError` и инфраструктуру (`buf-model-reader.ts`, `forge-config-reader.ts`), сохранив внутреннее устройство каталогов; в `apply-data-output/application/contracts.ts` остаются только контракты вывода. Проверка: файлы существуют на новых местах, на старых их нет.
- [x] 1.2 Обновить импорты в `src/apply-data-output/` (сценарий, `cli.ts`, `contracts.ts`) и в тестах `tests/apply-data-output/` (`adapters`, `model-reader`, `result-writer`, `rules`, `forge-config`, `use-case`) на пути `src/data-model/`. Проверка: `npx tsc --noEmit` без ошибок.
- [x] 1.3 Выделить `src/target-dictionary/`: перенести `postgresColumnType` из адаптера Liquibase в `postgresql.ts`, `opensearchPropertyType` из адаптера OpenSearch в `opensearch.ts`; адаптеры и `tests/apply-data-output/rules.test.ts` импортируют словарь оттуда. Проверка: `node --test tests/apply-data-output/` — все 34 теста зелёные.
- [x] 1.4 Подтвердить неизменность результата Инструмента вывода: файлы `tests/apply-data-output/project/expected/` не менялись (`git status --short -- tests/apply-data-output/project/expected/` пусто), а `mise run model-apply-data-check` проходит целиком — типы, 34 теста и «рабочая» на службах окружения.

## 2. Домен сверки: образ цели и правило

Чистый код без служб и драйверов (D2); тесты — `node:test` и `node:assert/strict`, как у Инструмента вывода.

- [x] 2.1 Завести `src/db-model-verification/domain/image.ts` с типами `TargetImage`, `ImageEntity`, `ImageAttribute`, `ImageEnumType` по D2. Проверка: `npx tsc --noEmit` без ошибок.
- [x] 2.2 Завести `src/db-model-verification/domain/difference.ts`: `Difference` с закрытым перечнем девяти видов ADR и порядковым номером вида для сортировки отчёта. Проверка: `npx tsc --noEmit` без ошибок.
- [x] 2.3 Реализовать `src/db-model-verification/domain/verify.ts` — `verify(ожидаемый, прочитанный)`: Сущности и Атрибуты по имени, `typeKey`, `nullable` (когда выражен с обеих сторон), `identifier`, `reference`, типы enum как упорядоченный перечень; без знаний о целевых системах. Проверка: `node --test tests/db-model-verification/verify.test.ts` зелёный — по тесту на сценарии спеки: нет колонки, нет таблицы, лишняя таблица, тип расходится, uuid без внешнего ключа, обязательность расходится, составной первичный ключ и первичного ключа нет, ссылка (нет, другая таблица, лишняя в базе, имя ограничения не сравнивается), значения переставлены, лишний тип enum, неиспользуемое перечисление; для OpenSearch — нет индекса, нет поля, лишнее поле, тип расходится, `text` без подключа, `integer` против `int64`; пустые образы сходятся.

## 3. Приложение: сценарий и порты

- [x] 3.1 Завести `src/db-model-verification/application/contracts.ts`: `VerificationInput`, `VerificationOutput` с исходами `matches`, `differences`, `violations`, порты `DraftImageBuilder`, `TargetSchemaReader`, `ReportWriter`; `ModelReader` и `ConfigReader` импортируются из `src/data-model/`. Проверка: `npx tsc --noEmit` без ошибок.
- [x] 3.2 Реализовать `src/db-model-verification/application/verify-model-use-case.ts` с порядком шагов по D5: модель, её нарушения, конфигурация, её нарушения, ожидаемый образ, чтение базы данных, правило, отчёт; пустой черновик даёт пустой ожидаемый образ и сверяется. Проверка: `node --test tests/db-model-verification/verify-model-use-case.test.ts` с подменными реализациями портов зелёный — нарушения модели и конфигурации возвращаются, не обращаясь к читателю; пустой черновик сверен с прочитанным образом; ошибка читателя выходит как `EnvironmentError`.

## 4. Инфраструктура: читатели, образ черновика, отчёт, команда

- [x] 4.1 Написать `src/db-model-verification/infrastructure/draft-image-builder.ts`: `DomainModel` и цель → ожидаемый образ по D2 — имена через `toSnakeCase`, ключи типов через `src/target-dictionary/`, `nullable`, `identifier`, `reference`, только используемые перечисления; для OpenSearch — имена и ключи типов. Проверка: `node --test tests/db-model-verification/draft-image.test.ts` зелёный — ожидаемый образ учебной модели для обеих целей; для каждого типа словаря ключ даёт та же функция, что работает в адаптерах вывода.
- [x] 4.2 Снять фикстуры: применить Данные наката учебной модели к службам окружения (`mise run model-apply-data-setup`, накат руками), сохранить ответы четырёх запросов каталога PostgreSQL и ответ `_mapping` OpenSearch в `tests/db-model-verification/fixtures/` и убрать созданное. Проверка: фикстуры существуют и содержат `customer`, `order` и тип `order_status`; созданное убрано.
- [x] 4.3 Написать `src/db-model-verification/infrastructure/postgresql/schema-reader.ts`: подключение через `pg` вводится параметром; транзакция только для чтения; четыре запроса по D3; нормализация типов; первичные и внешние ключи; типы enum; служебные таблицы отсеиваются. Проверка: `node --test tests/db-model-verification/postgresql-reader.test.ts` на фикстурах 4.2 зелёный — образ учебной модели, `databasechangelog` и `databasechangeloglock` отсеяны, `int4` даёт `integer`, `int8` — `bigint`, неизвестный тип остаётся ключом как есть.
- [x] 4.4 Написать `src/db-model-verification/infrastructure/opensearch/schema-reader.ts`: `GET /<префикс>*/_mapping` с базовой аутентификацией, ответ вводится параметром; имена с точки отсеиваются; ключи `text+keyword` и производные по D4. Проверка: `node --test tests/db-model-verification/opensearch-reader.test.ts` на фикстуре 4.2 с добавленными чужим и системным индексами зелёный — поля учебной модели, лишние индексы отсеяны, `text` без подключа и `object` дают ключи и подписи из спеки.
- [x] 4.5 Написать `src/db-model-verification/infrastructure/stdout-report-writer.ts`: строки по спеке, сортировка по объекту, виду и подписям, итог последней строкой. Проверка: `node --test tests/db-model-verification/report-writer.test.ts` зелёный — дрейф PostgreSQL даёт в точности строки спеки и итог «расхождений 2», при сходстве одна строка.
- [x] 4.6 Написать `src/db-model-verification/cli.ts`: разбор аргументов встроенным `util.parseArgs` по D5, значения по умолчанию из переменных окружения, секреты только из переменных, сборка зависимостей, коды 0, 1, 2. Проверка: `node --test tests/db-model-verification/cli.test.ts` без служб зелёный — цель не задана (код 2), `--password` (код 2), секрет не задан (код 2), нарушения черновика на случаях `entity-without-id`, `unknown-reference`, `type-out-of-dictionary` из `tests/apply-data-output/cases/` (код 2, файл и строка в stderr), недоступная база данных (код 2, stdout пуст).
- [x] 4.7 Сверить типы и тесты модуля целиком: `npx tsc --noEmit && node --test tests/db-model-verification/` без ошибок и без служб.

## 5. Зависимости и задачи mise

- [x] 5.1 Перенести `pg` из `devDependencies` в `dependencies` в `package.json`, выполнить `npm install`. Проверка: `npm ci` проходит; `git diff -- package.json package-lock.json` показывает только перенос пакета.
- [x] 5.2 Добавить в `mise.toml` задачу `model-db-verify` — `node src/db-model-verification/cli.ts`, аргументы после `--`, описание по образцу `model-apply-data`. Проверка: `mise tasks ls` называет задачу; `mise run model-db-verify -- tests/apply-data-output/project --target nosuch` завершается кодом 2.

## 6. Доказательство «рабочая» и документация

Нужны службы окружения (`mise run env-up`), Liquibase с пакетами PostgreSQL и секреты каскада mise.

- [x] 6.1 Вынести шаги наката и уборки учебного проекта из `tests/apply-data-output/working-check.ts` в `tests/support/apply-training-project.ts` и перевести существующую проверку на него без изменения поведения. Проверка: `mise run model-apply-data-check` зелёная, префиксы `forge_apply_data_check_` прежние.
- [x] 6.2 Написать `tests/db-model-verification/working-check.ts` по D10 с префиксом `forge_db_verify_check_`: накат, сверка обеих целей (код 0, точные итоговые строки), дрейф, сверка (код 1, отчёт в точности по спеке), уборка и проверка удаления; недоступная служба — ошибка с именем службы. Проверка: `node tests/db-model-verification/working-check.ts` на службах проходит; после прогона базы `forge_db_verify_check_pg` и индексов `forge_db_verify_check_*` нет.
- [x] 6.3 Добавить в `mise.toml` задачу `model-db-verify-check` по D9. Проверка: `mise run model-db-verify-check` зелёная.
- [x] 6.4 Обновить `CONTRIBUTING.md`: модули `data-model`, `target-dictionary` и `db-model-verification` в разделе «Устройство репозитория», команда `mise run model-db-verify-check` в разделе «Проверки», строка версии. Проверка: обе команды раздела «Проверки» для Инструментов выполняются — `mise run model-apply-data-check` и `mise run model-db-verify-check`.
- [x] 6.5 Итоговая проверка: `mise run model-check && mise run model-apply-data-check && mise run model-db-verify-check` зелёные, а `git status --short` показывает только файлы этого изменения — служебных таблиц, каталогов результата и фикстур вне `tests/` нет.

## Workflow follow-up

- Зафиксировать новые пути в design.md активного изменения `apply-data-output` (строка 1.0.2) — только по явному разрешению пользователя: артефакт соседнего изменения.
- Независимая экспертиза документов изменения навыком DomainAuditor — по запросу пользователя.
- Коммит — по явной команде пользователя (GIT-015); архивация изменения — после проверки реализации.

---

## Версионирование

| Версия | Дата | Задача | Агент | Модель | Описание изменений |
|--------|------|--------|-------|--------|--------------------|
| 1.0.0 | 2026-12-04 | FRGT-008: сверить Модель из базы данных с черновиком | ZCode | GLM-5.4 | Начальное создание: шесть групп — общий код, Домен сверки, Приложение, Инфраструктура, зависимости и задачи mise, доказательство «рабочая» и документация; 23 задачи со способом проверки; шаги по завершении |
