# Tasks

Задачи изменения `apply-tools` — от Домена «Наката» через сценарии, инфраструктуру и команды к Сверке 2, доказательству «рабочая» и документам; порядок — по зависимостям.

---

## Навигация

- [1. «Накат»: домен](#1-накат-домен)
- [2. «Накат»: приложение](#2-накат-приложение)
- [3. «Накат»: инфраструктура](#3-накат-инфраструктура)
- [4. «Накат»: команда и публичный вход](#4-накат-команда-и-публичный-вход)
- [5. «Сверка»: Сверка 2](#5-сверка-сверка-2)
- [6. Доказательство «рабочая» и задачи mise](#6-доказательство-рабочая-и-задачи-mise)
- [7. Документы](#7-документы)
- [8. Интеграционные проверки](#8-интеграционные-проверки)
- [Workflow follow-up](#workflow-follow-up)
- [Версионирование](#версионирование)

---

## 1. «Накат»: домен

- [x] 1.1 Написать `src/data-model/apply/domain/verification-database.ts`: объекты-значение координат Проверочной базы данных — имя базы (`forge_verification` или `forge_verification_<суффикс>` из строчных латиницы, цифр и подчёркивания, до 63 знаков) и префикс индексов (`forge_verification_` или `forge_verification_<суффикс>_`); умолчания — `forge_verification` и `forge_verification_`; невалидное значение не создаётся — нарушение с текстом правила из сценария шага 2 (D2); проверить: `node --test tests/data-model/apply/verification-database.test.ts` зелёный — умолчания, суффиксы, отказы для `orders`, `forge_verification_` в имени базы, верхнего регистра, 64 знаков, префикса без замыкающего подчёркивания.
- [x] 1.2 Написать `src/data-model/apply/domain/migration-failure.ts`: правило исхода отказа Liquibase — код 0 отказа нет; код больше 0 с маркером `Validation Failed` или `Migration failed for change set` — неприменимость; прочий отказ — среда (D5); проверить: тот же тест зелёный — оба маркера, отказ без маркеров, успех, маркер при коде 0 не считается отказом.

## 2. «Накат»: приложение

- [x] 2.1 Дополнить `src/data-model/apply/application/contracts.ts` портами и контрактами (D2, D3): `VerificationDatabase` (служебное подключение: проверка связи, проверка целевой базы, пересоздание, удаление, проверка отсутствия), `SearchIndices` (перечень, удалить, создать), `Migrations` (применить — код и вывод), `ApplyDataSource` (прочитать Index JSON), `RunOutput` (`out`, `err`), `ApplyRehearsal` (проверить целевую базу, проба миграций, перечень индексов, чтение Index JSON), вход `VerificationRunInput` и выход `VerificationRunOutput` трёх видов; проверить: `npx tsc --noEmit` даёт код 0.
- [x] 2.2 Написать `src/data-model/apply/application/ping-verification-database.ts`: обе службы на связи и секреты заданы, без изменений; недоступная служба — ошибка окружения с текстом сценария; проверить: `node --test tests/data-model/apply/verification-run.test.ts` зелёный на подставных портах — успех даёт `done` и строку «Службы доступны: PostgreSQL (порт …) и OpenSearch (порт …) отвечают, секреты заданы.», недоступный PostgreSQL — ошибку окружения с именем службы, портом и причиной, ни один изменяющий метод портов не вызван.
- [x] 2.3 Написать `src/data-model/apply/application/prepare-verification-database.ts`: сначала обе службы, затем пересоздание базы, удаление индексов с префиксом, проверка пустоты; проверить: тот же тест зелёный — порядок вызовов (службы раньше базы), недоступная служба оставляет базу нетронутой, оставшийся индекс — ошибка окружения с именем, итоговая строка равна строке сценария.
- [x] 2.4 Написать `src/data-model/apply/application/apply-to-verification-database.ts`: Данные наката, целевая база, Liquibase `update`, затем индекс по каждому Index JSON; отказ Liquibase — по правилу 1.2 (неприменимость — `not-applied`, среда — ошибка окружения), отказ OpenSearch — `not-applied` с текстом «Цель postgresql применена; цель opensearch: …»; проверить: тот же тест зелёный — успех с итоговой строкой сценария, неприменимость даёт `not-applied`, ошибка среды — ошибку окружения с кодом отказа, отказ OpenSearch — `not-applied`, после отказа Liquibase индексы не создаются.
- [x] 2.5 Написать `src/data-model/apply/application/clean-verification-database.ts`: удаление базы и индексов, проверка пустоты; проверить: тот же тест зелёный — пустая база даёт `done`, оставшиеся база и индексы — `not-applied` с именами.

## 3. «Накат»: инфраструктура

- [x] 3.1 Написать `src/data-model/apply/infrastructure/verification-database/environment.ts`: чтение `PG_PORT` и `OPENSEARCH_PORT` с умолчаниями, секретов `POSTGRES_PASSWORD` и `OPENSEARCH_ADMIN_PASSWORD` — незаданный секрет даёт ошибку окружения с текстом сценария (D8); проверить: `node --test tests/data-model/apply/verification-database-infrastructure.test.ts` зелёный без служб — умолчания портов, переменная порта, незаданный секрет называет переменную.
- [x] 3.2 Написать `src/data-model/apply/infrastructure/verification-database/postgresql-admin.ts` над `pg`: служебная база `postgres`, `DROP DATABASE IF EXISTS … WITH (FORCE)`, `CREATE DATABASE`, проверка целевой базы запросом `SELECT 1`, проверка отсутствия в `pg_database`; подключение оформляется закрытием в `finally`; проверить: `npx tsc --noEmit` даёт код 0, `mise run arch-lint` не находит в Приложении и Домене импортов `pg`.
- [x] 3.3 Написать `src/data-model/apply/infrastructure/verification-database/opensearch-indices.ts` над `fetch`: Basic `admin`, перечень `_cat/indices?h=index&format=json`, фильтр «с префикса и не системный», удаление и создание индекса; причина недоступной службы дополняется кодом сертификата из перечня сценария; проверить: тот же тест 3.1 зелёный — фильтр перечня отбрасывает чужие и системные индексы, при коде сертификата причина называет код и оба выхода, прочая ошибка причины сертификата не получает.
- [x] 3.4 Написать `src/data-model/apply/infrastructure/verification-database/liquibase-migrations.ts`: запуск `liquibase` процессом без оболочки из корня forge, changelog — путём относительно корня, окружение — копия окружения команды с добавленной `LIQUIBASE_COMMAND_PASSWORD` и удалёнными `POSTGRES_PASSWORD` и `OPENSEARCH_ADMIN_PASSWORD`, вывод — в `RunOutput` по мере появления (D8); проверить: `npx tsc --noEmit` даёт код 0; окружение дочернего процесса проверяется доказательством «рабочая» (задача 6.1).
- [x] 3.5 Написать `src/data-model/apply/infrastructure/verification-database/apply-data-source.ts`: чтение корневого changelog и Index JSON каталога проекта, отсутствие — ошибка окружения с подсказкой сценария; проверить: тот же тест 3.1 зелёный во временном каталоге — файлы читаются в порядке имён, нет changelog и нет каталога `opensearch` — ошибки с подсказкой о выводе Данных наката.
- [x] 3.6 Написать `src/data-model/apply/infrastructure/run-output.ts`: `RunOutput` на `process.stdout` и `process.stderr`; проверить: `npx tsc --noEmit` даёт код 0.

## 4. «Накат»: команда и публичный вход

- [x] 4.1 Дополнить `src/data-model/apply/cli.ts` подкомандами `ping`, `prepare`, `apply`, `clean` с флагами `--database` и `--index-prefix` (D6): разбор встроенным `util.parseArgs`, строгий; `--password` отвергается до разбора остальных; координаты вне правила — код 2 до служб; выход сценария — код 0, 1 или 2; авария — одна строка причины и код 2; прежние вызовы (вывод Данных наката, `export`) без изменений; проверить: `node --test tests/data-model/apply/` зелёный — новый `run-cli.test.ts` без служб: нет подкоманды, `--password`, имя и префикс вне правила, секрет не задан, неизвестный флаг, Накат без подготовленной базы и без Данных наката; прежние `cli.test.ts`, `export-cli.test.ts` не изменились.
- [x] 4.2 Дополнить публичный вход `src/data-model/apply/index.ts`: отдать `migrationFailureKind` и фабрику `createApplyRehearsal({ projectDir, database, indexPrefix, output, env })` — `ApplyRehearsal` над инфраструктурой 3.2–3.5 (D4); проверить: `npx tsc --noEmit` даёт код 0, `mise run arch-lint` даёт код 0.

## 5. «Сверка»: Сверка 2

- [x] 5.1 Дополнить `src/data-model/verification/application/contracts.ts`: порт `ApplyDataProbe` (проверить целевую базу, проба миграций, перечень индексов, чтение Index JSON), вход `CheckApplyDataInput` и выход `CheckApplyDataOutput` (D4); проверить: `npx tsc --noEmit` даёт код 0.
- [x] 5.2 Написать `src/data-model/verification/application/check-apply-data.ts`: целевая база, проба Liquibase `update-sql`, статическая проверка OpenSearch, итог; тексты stdout и stderr — сценария шага 2; отказ пробы Liquibase классифицируется правилом из входа «Наката» (D5); проверить: `node --test tests/data-model/verification/check-apply-data.test.ts` зелёный на подставном порте — применимы к обеим целям, неприменимы по каждой причине (отказ пробы, Index JSON не разбирается, нет `mappings.properties`, индекс уже есть), ошибка среды даёт ошибку окружения, применимые не вызывают изменяющих методов порта.
- [x] 5.3 Написать `src/data-model/verification/infrastructure/apply-data-probe.ts`: адаптер порта, импортирует фабрику `createApplyRehearsal` из публичного входа «Наката» (D4); проверить: `mise run arch-lint` даёт код 0 — импорт идёт через вход, внутренних файлов «Наката» нет.
- [x] 5.4 Дополнить `src/data-model/verification/cli.ts` подкомандой `check-apply-data` с теми же флагами и правилами аргументов, Сверка 3 без изменений (D6); проверить: `node --test tests/data-model/verification/` зелёный — `cli.test.ts` дополнен: `check-apply-data` с `--password`, именем вне правила, секретом не задан, вызов без подкоманды — прежний код 2; прежние тесты не изменились.

## 6. Доказательство «рабочая» и задачи mise

- [x] 6.1 Написать `tests/data-model/apply/verification-database-working-check.ts` (D10): имя базы `forge_verification_apply_check`, префикс `forge_verification_apply_check_`; цепочка `ping` → `prepare` → `check-apply-data` → `apply` → Сверка 3 по обеим целям → `clean` → проверка пустоты; отрицательные исходы внутри цепочки — заранее созданный индекс даёт Сверке 2 код 1 с причиной, имя вне правила — код 2; недоступная служба — ошибка с именем, уборка в `finally`; проверить: `mise run env-up && mise run model-apply-run-check` даёт код 0, после прогона базы и индексов нет.
- [x] 6.2 Добавить в `mise.toml` задачи `model-apply-run` (Накат в Проверочную базу данных — аргументы после `--`), `model-apply-check` (Сверка 2) и `model-apply-run-check` (типы, юнит-тесты `tests/data-model/apply/` и `tests/data-model/verification/`, затем доказательство «рабочая»); проверить: `mise tasks` перечисляет три задачи, `mise run model-apply-run-check` даёт код 0 на поднятых службах.
- [x] 6.3 Дополнить `CONTRIBUTING.md` раздел «Проверки» командой `model-apply-run-check` и деревом — новые каталоги `verification-database/` и тесты; проверить: `mise run docs-check` даёт код 0.

## 7. Документы

- [x] 7.1 Написать `docs/adr/verification-database-apply.md` 1.0.0: решения D1–D10 проекта с рассмотренными вариантами, последствия, ограничения; открыть объявлением предмета «продукт»; проверить: `mise run docs-check` даёт код 0.
- [x] 7.2 Дополнить `docs/adr/model-change-workflow.md` следующей версией: в таблице функций исполнители подготовки, Сверки 2, Наката и очистки названы Инструментами со ссылкой на новое ADR; риск «для Наката реляционной цели нужен Инструмент» снят; проверить: `mise run docs-check` даёт код 0.
- [x] 7.3 Дополнить `docs/adr/context-boundaries.md` следующей версией: в таблице контекстов у «Сверки» и «Наката» закрыты клетки «Сверка 2» и «применение данных наката»; в разделе «Публичный вход» у «Наката» — правило исхода отказа и фабрика репетиции; карта зависимостей без изменений; проверить: `mise run docs-check` даёт код 0.
- [x] 7.4 Дополнить `docs/reference.md` следующей версией записями «Накат в Проверочную базу данных» и «Сверка 2 — применимость данных наката»: вызов, аргументы, умолчания, коды возврата таблицей, переменная окружения `NODE_TLS_REJECT_UNAUTHORIZED`; в таблицу задач mise — три новые задачи; проверить: `mise run docs-check` даёт код 0, команды из записей выполняются как записаны.

## 8. Интеграционные проверки

- [x] 8.1 Прогнать проверки проекта целиком: `npx tsc --noEmit`, `node --test tests/data-model/`, `mise run arch-lint`, `mise run docs-check`; проверить: все четыре команды дают код 0.
- [x] 8.2 Прогнать прежние доказательства «рабочая» на службах окружения: `mise run model-form-check`, `mise run model-apply-data-check`, `mise run model-db-verify-check`; проверить: все три дают код 0 — поведение прежних Инструментов не изменилось.
- [x] 8.3 Убедиться, что старый процесс не затронут: `git diff --stat main -- .zcode/workflows/` пуст; `.zcode/workflows/model-change.dwf.ts` и `.zcode/workflows/model-change.step2.ts` побайтно равны версии `main`; проверить: обе проверки дают пустой вывод.

## Workflow follow-up

- Показ состава коммита; коммит и слияние в `main` — по явной команде оператора.
- Архивация изменения — после проверок 8.1–8.3.
- Следующее изменение — FRGT-019 `tools-mcp`: новые команды становятся инструментами MCP.

## Версионирование

| Версия | Дата | Задача | Агент | Модель | Описание изменений |
|--------|------|--------|-------|--------|--------------------|
| 1.0.0 | 2026-12-12 | FRGT-018, OpenSpec change `apply-tools` | ZCode | GLM-5.4 | Начальное создание: 29 задач в восьми группах — Домен «Наката», сценарии, инфраструктура, команда и публичный вход, Сверка 2, доказательство «рабочая» и задачи mise, документы, интеграционные проверки |
